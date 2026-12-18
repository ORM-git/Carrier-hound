/**
 * The real validator, no module mock: a 100% code must come back ok with amountPaise 0, and an unlisted percent
 * must still be refused. This is the check the redeem route's mocked tests could not make - they feed the happy
 * path by hand, so they cannot tell whether a 100% code can exist at all.
 */
import { describe, it, expect } from "vitest";
import { validatePromoForOrder } from "@/lib/billing/promoCodes";

const MONTHLY = { type: "plan", code: "monthly", amount_paise: 79900 };

function admin(opts: { promo: any; paid?: any[]; mine?: any[]; count?: number }) {
  const call: any = { paid: opts.paid ?? [], mine: opts.mine ?? [], count: opts.count ?? 0 };
  const chain = (get: () => any) => {
    const o: any = {
      eq: () => o,
      in: () => o,
      limit: () => o,
      maybeSingle: async () => get(),
      then: (res: any, rej: any) => Promise.resolve(get()).then(res, rej),
    };
    return o;
  };
  return {
    from: (table: string) => ({
      select: (_cols: string, sel?: any) => {
        if (table === "promo_codes") return chain(() => ({ data: opts.promo, error: null }));
        if (sel?.head) return chain(() => ({ count: call.count, error: null }));
        // payment_orders: the first select is the "already paid" check, the second the user's open orders.
        const first = call.paidUsed !== true;
        call.paidUsed = true;
        return chain(() => ({ data: first ? call.paid : call.mine, error: null }));
      },
    }),
  } as any;
}

describe("validatePromoForOrder with a full-grant code", () => {
  it("accepts a 100% code at exactly zero, without going through discountedPaise", async () => {
    const res = await validatePromoForOrder(
      admin({ promo: { id: "p1", code: "BANANA100", percent: 100, active: true, max_redemptions: 10 } }),
      "u1",
      "BANANA100",
      MONTHLY,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.percent).toBe(100);
    expect(res.amountPaise).toBe(0);
    expect(res.regularPaise).toBe(79900);
    expect(res.maxRedemptions).toBe(10);
  });

  it("still refuses a percent that is not an allowed discount", async () => {
    const res = await validatePromoForOrder(
      admin({ promo: { id: "p2", code: "CM-ODD", percent: 35, active: true, max_redemptions: null } }),
      "u1",
      "CM-ODD",
      MONTHLY,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("PROMO_INVALID");
    expect(res.status).toBe(422);
  });

  it("prices an ordinary discount exactly as before", async () => {
    const res = await validatePromoForOrder(
      admin({ promo: { id: "p3", code: "CM-AAAA", percent: 40, active: true, max_redemptions: null } }),
      "u1",
      "CM-AAAA",
      MONTHLY,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.amountPaise).toBe(47900);
  });

  it("refuses a 100% code once the row's cap is reached", async () => {
    const res = await validatePromoForOrder(
      admin({ promo: { id: "p1", code: "BANANA100", percent: 100, active: true, max_redemptions: 10 }, count: 10 }),
      "u1",
      "BANANA100",
      MONTHLY,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.code).toBe("PROMO_EXHAUSTED");
  });
});
