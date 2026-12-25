import { describe, it, expect } from "vitest";
import { findOpenOfferOrder, reusableOfferOrder, validateOfferForOrder } from "@/lib/billing/offers";

const ID = "11111111-1111-4111-8111-111111111111";
const mk = (nowIso: string, expIso = "2026-12-04T00:10:00Z", err: any = null, id = ID) => ({
  rpc: async () => ({
    data: [{ id, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z", expires_at: expIso, server_now: nowIso, expired: true, consumed: false }],
    error: err,
  }),
});

/**
 * 25 Dec 2026: the verify-side expiry gate is gone. A reader who left checkout open past the offer's expiry had the
 * money taken and the order refused (verify answered 409 OFFER_EXPIRED after Razorpay had captured the payment).
 * Verify now trusts the captured amount against the amount the order was created at, and only a NEW order on an
 * expired offer is refused. These cells pin both halves at the level that can be pinned without the provider.
 */
describe("verify no longer refuses an offer order for age (25 Dec 2026)", () => {
  it("neither verify path gates on the offer any more", async () => {
    const fs = await import("node:fs");
    for (const f of ["netlify/functions/billing-razorpay-verify.ts", "src/app/api/billing/razorpay/verify/route.ts"]) {
      const src = fs.readFileSync(f, "utf8");
      expect(src, f).not.toContain("checkOfferOrderStillPayable");
      expect(src, f).not.toContain("OFFER_EXPIRED");
    }
  });

  it("a NEW order on an expired offer is still refused", async () => {
    // The other half of the same decision: the reader who is still at checkout keeps the price they were shown, and
    // nobody can start a fresh order on a lapsed offer.
    const db = {
      rpc: async () => ({
        data: [{ id: ID, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z", expires_at: "2026-12-04T00:10:00Z", server_now: "2026-12-04T09:00:00Z", expired: true, consumed: false }],
        error: null,
      }),
    };
    expect(await validateOfferForOrder(db, "u1", ID, { type: "plan", code: "monthly", amount_paise: 79900 }))
      .toEqual({ ok: false, code: "OFFER_EXPIRED", status: 409 });
  });
});

describe("findOpenOfferOrder", () => {
  // Tracks the eq filters so the test can prove the lookup is per offer AND per plan (migration 20261205b).
  const db = (data: any, error: any = null, filters: Record<string, any> = {}) => ({
    from: () => ({
      select: () => {
        const builder: any = {
          eq: (field: string, value: any) => { filters[field] = value; return builder; },
          in: () => ({ limit: async () => ({ data, error }) }),
        };
        return builder;
      },
    }),
  });
  it("reports exists (with the row) / none / error, scoped to the offer and the plan", async () => {
    const row = { provider_order_id: "o1", amount_paise: 49900, currency: "INR", mode: "test", status: "created" };
    const filters: Record<string, any> = {};
    expect(await findOpenOfferOrder(db([row], null, filters), ID, "weekly")).toEqual({ ok: true, exists: true, order: row });
    expect(filters).toEqual({ offer_id: ID, plan_code: "weekly" });
    expect(await findOpenOfferOrder(db([]), ID, "monthly")).toEqual({ ok: true, exists: false, order: null });
    expect(await findOpenOfferOrder(db(null, { message: "x" }), ID, "monthly")).toEqual({ ok: false });
  });

  it("scopes the lookup to the reader when one is given", async () => {
    // Live, 20 Dec 2026: the lookup was per offer and per plan only, so one reader's open offer order could answer for
    // another reader and refuse their purchase with OFFER_ORDER_PENDING. The reader is part of the question now.
    const filters: Record<string, any> = {};
    await findOpenOfferOrder(db([], null, filters), ID, "monthly", "u-reader");
    expect(filters).toEqual({ offer_id: ID, plan_code: "monthly", user_id: "u-reader" });
  });
});

describe("reusableOfferOrder", () => {
  const o = { provider_order_id: "o1", amount_paise: 49900, currency: "INR", mode: "test", status: "created" };
  it("only an unpaid, same-amount, same-mode order with a provider id", () => {
    expect(reusableOfferOrder(o, 49900, "test")).toBe(o);
    expect(reusableOfferOrder({ ...o, status: "paid" }, 49900, "test")).toBeNull();
    expect(reusableOfferOrder(o, 47900, "test")).toBeNull();
    expect(reusableOfferOrder(o, 49900, "live")).toBeNull();
    expect(reusableOfferOrder({ ...o, provider_order_id: null }, 49900, "test")).toBeNull();
    expect(reusableOfferOrder(null, 49900, "test")).toBeNull();
  });
});
