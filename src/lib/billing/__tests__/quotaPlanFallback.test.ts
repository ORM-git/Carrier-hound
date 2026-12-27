import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * getPlanQuota used to resolve an unrecognised plan_id through `|| PLAN_DEFINITIONS.monthly`, and
 * mapPlanIdToCode() answers "monthly" for anything it does not recognise. Together that handed a monthly
 * allowance - 60 resume and cover-letter generations per 30 days - to a reader whose plan_id was blank,
 * misspelled or retired, including a weekly buyer's 15. These tests pin the fail-closed behaviour: an
 * unknown id gets the smallest paid allowance (weekly) and an error someone can find, recognised ids are
 * unchanged, and the deliberate `pro_comp` comp mapping still lands on monthly.
 */
const state = vi.hoisted(() => ({
  sub: null as any,
  dbPlan: null as any,
  warnings: [] as Array<{ message: string; meta: any }>,
  errors: [] as Array<{ message: string; meta: any }>,
}));

vi.mock("../serverEntitlement", () => ({
  getServerEntitlement: async () => ({
    isPro: true,
    status: "active",
    planName: "Pro",
    inGracePeriod: false,
  }),
}));

vi.mock("@/lib/observability/logger", () => ({
  createLogger: () => ({
    warn: (message: string, meta: any) => state.warnings.push({ message, meta }),
    error: (message: string, meta: any) => state.errors.push({ message, meta }),
    info: () => {},
    debug: () => {},
  }),
}));

const chain = (resolve: () => any) => {
  const obj: any = {
    select: () => obj,
    eq: () => obj,
    gt: () => obj,
    gte: () => obj,
    order: () => obj,
    limit: () => obj,
    maybeSingle: async () => resolve(),
    then: (onFulfilled: any) => Promise.resolve(resolve()).then(onFulfilled),
  };
  return obj;
};

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      if (table === "subscriptions") return chain(() => ({ data: state.sub, error: null }));
      if (table === "plans") return chain(() => ({ data: state.dbPlan, error: null }));
      return chain(() => ({ data: [], error: null, count: 0 }));
    },
  }),
}));

import { getPlanQuota, PLAN_DEFINITIONS, resolveRecognisedPlanCode } from "../quota";

const NOW = new Date("2026-12-23T04:30:00.000Z");

const subRow = (planId: string | null) => ({
  plan_id: planId,
  current_period_start: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(),
  current_period_end: new Date(NOW.getTime() + 5 * 86_400_000).toISOString(),
  created_at: new Date(NOW.getTime() - 2 * 86_400_000).toISOString(),
});

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  state.sub = null;
  state.dbPlan = null;
  state.warnings = [];
  state.errors = [];
});

describe("getPlanQuota plan resolution", () => {
  it("gives a recognised weekly buyer the weekly quota and stays quiet", async () => {
    state.sub = subRow("weekly");
    const quota = await getPlanQuota("user-1", NOW);
    expect(quota.planCode).toBe("weekly");
    expect(quota.resumesRemaining).toBe(PLAN_DEFINITIONS.weekly.resume_quota);
    expect(state.warnings).toHaveLength(0);
  });

  it("fails closed to the smallest paid allowance for an unrecognised plan_id, and says so", async () => {
    state.sub = subRow("legacy_mystery_plan");
    const quota = await getPlanQuota("user-1", NOW);
    expect(quota.planCode).toBe("weekly");
    expect(quota.resumesRemaining).toBe(PLAN_DEFINITIONS.weekly.resume_quota);
    expect(quota.resumesRemaining).toBeLessThan(PLAN_DEFINITIONS.monthly.resume_quota);
    expect(quota.dailyCap).toBeGreaterThan(0);
    expect(state.warnings).toHaveLength(0);
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0].message).toContain("Unrecognised plan_id");
    expect(state.errors[0].meta).toEqual({ planId: "legacy_mystery_plan" });
  });

  it("fails closed for a blank or missing plan_id", async () => {
    for (const planId of [null, "", "   "]) {
      state.errors = [];
      state.sub = subRow(planId as any);
      const quota = await getPlanQuota("user-1", NOW);
      expect(quota.planCode).toBe("weekly");
      expect(quota.resumesRemaining).toBe(PLAN_DEFINITIONS.weekly.resume_quota);
      expect(state.errors).toHaveLength(1);
    }
  });

  it("keeps the deliberate pro_comp comp mapping on monthly", async () => {
    state.sub = subRow("pro_comp");
    const quota = await getPlanQuota("user-1", NOW);
    expect(quota.planCode).toBe("monthly");
    expect(state.warnings).toHaveLength(0);
  });

  it("maps every plan_id that exists in production today, explicitly", () => {
    // Production's distinct plan_id values (SQL lane read of all twelve subscription rows, 23 Dec 2026).
    // domestic_monthly_199 is a data-only id on the domestic comp rows: it must stay monthly, not fall to
    // the fail-closed default, or four real accounts lose 45 generations each.
    const productionIds: Array<[string, string]> = [
      ["weekly", "weekly"],
      ["monthly", "monthly"],
      ["quarterly", "quarterly"],
      ["domestic_monthly_199", "monthly"],
      ["pro_comp", "monthly"],
    ];
    for (const [planId, expected] of productionIds) {
      expect(resolveRecognisedPlanCode(planId), planId).toBe(expected);
    }
    // Aliases the build knows about beyond that list.
    expect(resolveRecognisedPlanCode("intl_monthly_9")).toBe("monthly");
    expect(resolveRecognisedPlanCode("week")).toBe("weekly");
    // The default exists only for something nobody has seen.
    expect(resolveRecognisedPlanCode("some_future_plan_v2")).toBeNull();
    expect(resolveRecognisedPlanCode(undefined)).toBeNull();
  });
});
