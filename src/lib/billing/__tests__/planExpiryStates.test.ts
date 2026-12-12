// Plan expiry, three states, both flag positions, every reader that answers "is this user Pro".
//
// The flag NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE only changes what an ENDED plan is called. It must not change
// anything else: with the flag off, an expired plan is the same "canceled" / "Free Tier" answer it is
// today, an active plan is still Pro, and an active plan with a null end date is still Pro (the manual
// grant rule). The date reported for an expired plan is the stored current_period_end, never a countdown.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const PAST = "2026-12-01T06:30:53.000Z";
const FUTURE = "2027-06-01T06:30:53.000Z";

const state = vi.hoisted(() => ({ row: null as any }));

/** The shape both readers build: .select().eq().order().limit().maybeSingle(). */
function builder() {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: state.row, error: null }),
  };
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ from: () => builder() }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: () => builder(),
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }),
      getUser: async () => ({ data: { user: { id: "u-1" } } }),
    },
  }),
}));

const ENV_KEYS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service-key";
  delete process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE;
  vi.resetModules();
  state.row = null;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function withFlag(on: boolean) {
  if (on) process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE = "true";
  else delete process.env.NEXT_PUBLIC_PLAN_EXPIRY_VISIBLE;
  vi.resetModules();
  const server = await import("@/lib/billing/serverEntitlement");
  const client = await import("@/lib/billing/subscription");
  return { getServerEntitlement: server.getServerEntitlement, getProAccessStatus: client.getProAccessStatus, getUserSubscription: client.getUserSubscription };
}

const expiredRow = { status: "active", plan_id: "monthly", current_period_end: PAST, grace_period_end: null };
const activeRow = { status: "active", plan_id: "monthly", current_period_end: FUTURE, grace_period_end: null };
const manualRow = { status: "active", plan_id: "domestic_monthly_199", current_period_end: null, grace_period_end: null };

describe("getServerEntitlement (server truth used by every API route)", () => {
  it("never subscribed: Free with the flag off and on", async () => {
    for (const on of [false, true]) {
      const { getServerEntitlement } = await withFlag(on);
      state.row = null;
      const r = await getServerEntitlement("u-1");
      expect(r.isPro).toBe(false);
      expect(r.status).toBe("none");
      expect(r.expirationDate).toBeUndefined();
    }
  });

  it("active plan with a future end: Pro with the flag off and on", async () => {
    for (const on of [false, true]) {
      const { getServerEntitlement } = await withFlag(on);
      state.row = activeRow;
      const r = await getServerEntitlement("u-1");
      expect(r.isPro).toBe(true);
      expect(r.status).toBe("active");
      expect(r.planName).toBe("Monthly");
      expect(r.expirationDate).toBe(FUTURE);
    }
  });

  it("expired plan, flag off: silently Free, exactly today's answer", async () => {
    const { getServerEntitlement } = await withFlag(false);
    state.row = expiredRow;
    const r = await getServerEntitlement("u-1");
    expect(r.isPro).toBe(false);
    expect(r.status).toBe("none");
    expect(r.planName).toBe("Free Tier");
    expect(r.expirationDate).toBeUndefined();
  });

  it("expired plan, flag on: expired, with the plan's own name and the stored end date", async () => {
    const { getServerEntitlement } = await withFlag(true);
    state.row = expiredRow;
    const r = await getServerEntitlement("u-1");
    expect(r.isPro).toBe(false);
    expect(r.status).toBe("expired");
    expect(r.planName).toBe("Monthly");
    expect(r.expirationDate).toBe(PAST);
  });

  it("active plan with a null end (manual grant) stays Pro with the flag on: the expiry flag never expires a grant", async () => {
    for (const on of [false, true]) {
      const { getServerEntitlement } = await withFlag(on);
      state.row = manualRow;
      const r = await getServerEntitlement("u-1");
      expect(r.isPro).toBe(true);
      expect(r.status).toBe("active");
      expect(r.expirationDate).toBeUndefined();
    }
  });
});

describe("getProAccessStatus (the client reader /jobs and /profile use)", () => {
  it("expired plan, flag off: canceled and Free Tier, byte for byte today's shape", async () => {
    const { getProAccessStatus } = await withFlag(false);
    state.row = expiredRow;
    const r = await getProAccessStatus("u-1");
    expect(r.isPro).toBe(false);
    expect(r.status).toBe("canceled");
    expect(r.planName).toBe("Free Tier");
    expect(r.expirationDate).toBe(PAST);
  });

  it("expired plan, flag on: expired, plan name kept, stored end date", async () => {
    const { getProAccessStatus } = await withFlag(true);
    state.row = expiredRow;
    const r = await getProAccessStatus("u-1");
    expect(r.isPro).toBe(false);
    expect(r.status).toBe("expired");
    expect(r.planName).toBe("Monthly");
    expect(r.expirationDate).toBe(PAST);
  });

  it("active and manual-grant rows are unchanged by the flag", async () => {
    for (const on of [false, true]) {
      const { getProAccessStatus } = await withFlag(on);
      state.row = activeRow;
      expect((await getProAccessStatus("u-1")).status).toBe("active");
      vi.resetModules();
      const again = await withFlag(on);
      state.row = manualRow;
      const manual = await again.getProAccessStatus("u-1");
      expect(manual.isPro).toBe(true);
      expect(manual.status).toBe("active");
    }
  });
});

describe("getUserSubscription (what settings renders from)", () => {
  it("expired plan: canceled with the flag off, expired with it on, end date kept either way", async () => {
    const off = await withFlag(false);
    state.row = { ...expiredRow, id: "s-1", user_id: "u-1", provider: "razorpay", currency: "INR", amount: 79900, current_period_start: "2026-11-01T00:00:00Z", cancel_at_period_end: false, metadata: {} };
    const a = await off.getUserSubscription("u-1");
    expect(a?.status).toBe("canceled");
    expect(a?.currentPeriodEnd).toBe(PAST);

    vi.resetModules();
    const on = await withFlag(true);
    state.row = { ...expiredRow, id: "s-1", user_id: "u-1", provider: "razorpay", currency: "INR", amount: 79900, current_period_start: "2026-11-01T00:00:00Z", cancel_at_period_end: false, metadata: {} };
    const b = await on.getUserSubscription("u-1");
    expect(b?.status).toBe("expired");
    expect(b?.currentPeriodEnd).toBe(PAST);
  });
});
