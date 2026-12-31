import { describe, it, expect } from "vitest";
import { AUTORENEW_PLANS, getAutoRenewPlan } from "@/lib/billing/autorenewPlans";
import { validateRazorpayPlan } from "@/lib/billing/validatePlan";
import { PLAN_PRICING } from "@/config/plans";

const planFetch = (plan: any) => (async () => new Response(JSON.stringify(plan), { status: 200 })) as unknown as typeof fetch;

describe("auto-renew plan mapping", () => {
  it("maps each prepaid plan to its Razorpay period, interval, ~1 year cap and price", () => {
    expect(AUTORENEW_PLANS.weekly).toMatchObject({ envVar: "RAZORPAY_AUTORENEW_PLAN_WEEKLY", period: "weekly", interval: 1, totalCount: 52, amountPaise: 29900 });
    expect(AUTORENEW_PLANS.monthly).toMatchObject({ envVar: "RAZORPAY_AUTORENEW_PLAN_MONTHLY", period: "monthly", interval: 1, totalCount: 12, amountPaise: 49900 });
    expect(AUTORENEW_PLANS.quarterly).toMatchObject({ envVar: "RAZORPAY_AUTORENEW_PLAN_QUARTERLY", period: "monthly", interval: 3, totalCount: 4, amountPaise: 107900 });
  });

  it("takes amounts from PLAN_PRICING so prices change in one place", () => {
    for (const code of ["weekly", "monthly", "quarterly"] as const) {
      expect(AUTORENEW_PLANS[code].amountPaise).toBe(PLAN_PRICING[code].price_paise);
    }
  });

  it("returns null for unknown or empty plan codes", () => {
    expect(getAutoRenewPlan("quarterly")?.interval).toBe(3);
    for (const bad of [null, undefined, "", "annual", "toString", "__proto__"]) {
      expect(getAutoRenewPlan(bad as any)).toBeNull();
    }
  });
});

describe("validateRazorpayPlan against the expected plan", () => {
  const inr = (amount: number) => ({ amount, currency: "INR" });

  it("accepts a matching quarterly plan (monthly x3) and rejects interval 1", async () => {
    const ok = await validateRazorpayPlan("plan_q", "k", "s", {
      expected: AUTORENEW_PLANS.quarterly,
      fetchFn: planFetch({ period: "monthly", interval: 3, item: inr(107900) }),
    });
    expect(ok.valid).toBe(true);

    const bad = await validateRazorpayPlan("plan_q", "k", "s", {
      expected: AUTORENEW_PLANS.quarterly,
      fetchFn: planFetch({ period: "monthly", interval: 1, item: inr(107900) }),
    });
    expect(bad).toMatchObject({ valid: false, code: "INVALID_PLAN_INTERVAL" });
  });

  // The owner's three live Razorpay plans, as he gave them on 31 Dec 2026. The gateway is a stub: this proves the spec
  // accepts plans of these shapes, not that Razorpay holds them.
  it.each([
    ["weekly", "plan_UIVW6yxfG8Nuzd", { period: "weekly", interval: 1, item: inr(29900) }],
    ["monthly", "plan_UIVW85ly6bUw3P", { period: "monthly", interval: 1, item: inr(49900) }],
    ["quarterly", "plan_UIVW9Gu4SJeL7p", { period: "monthly", interval: 3, item: inr(107900) }],
  ] as const)("accepts the live %s plan %s", async (code, id, plan) => {
    const asked: string[] = [];
    const res = await validateRazorpayPlan(id, "k", "s", {
      expected: AUTORENEW_PLANS[code],
      fetchFn: (async (url: string) => {
        asked.push(url);
        return new Response(JSON.stringify({ id, ...plan }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(res.valid).toBe(true);
    expect(asked).toEqual([`https://api.razorpay.com/v1/plans/${id}`]);
  });

  it("holds one price per plan: the spec has no second amount", () => {
    for (const spec of Object.values(AUTORENEW_PLANS)) {
      expect(Object.keys(spec).filter((k) => /amount/i.test(k))).toEqual(["amountPaise"]);
    }
  });

  it("rejects a weekly plan configured with the wrong period", async () => {
    const res = await validateRazorpayPlan("plan_w", "k", "s", {
      expected: AUTORENEW_PLANS.weekly,
      fetchFn: planFetch({ period: "monthly", interval: 1, item: inr(29900) }),
    });
    expect(res).toMatchObject({ valid: false, code: "INVALID_PLAN_PERIOD" });
  });

  it("defaults to the Rs 499 monthly plan when no expected plan is given", async () => {
    const res = await validateRazorpayPlan("plan_m", "k", "s", {
      fetchFn: planFetch({ period: "monthly", interval: 1, item: inr(39900) }),
    });
    expect(res).toMatchObject({ valid: false, code: "INVALID_PLAN_AMOUNT" });
  });
});
