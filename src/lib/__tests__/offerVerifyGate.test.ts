import { describe, it, expect } from "vitest";
import { checkOfferOrderStillPayable, findOpenOfferOrder, reusableOfferOrder, OFFER_VERIFY_GRACE_MINUTES } from "@/lib/billing/offers";

const ID = "11111111-1111-4111-8111-111111111111";
const mk = (nowIso: string, expIso = "2026-12-04T00:10:00Z", err: any = null, id = ID) => ({
  rpc: async () => ({
    data: [{ id, plan_code: "monthly", percent: 40, issued_at: "2026-12-04T00:00:00Z", expires_at: expIso, server_now: nowIso, expired: true, consumed: false }],
    error: err,
  }),
});

describe("checkOfferOrderStillPayable", () => {
  it("grace is 15 minutes", () => expect(OFFER_VERIFY_GRACE_MINUTES).toBe(15));
  it("before expiry and inside the grace: payable", async () => {
    expect(await checkOfferOrderStillPayable(mk("2026-12-04T00:09:59Z"), "u1", ID)).toEqual({ ok: true });
    expect(await checkOfferOrderStillPayable(mk("2026-12-04T00:25:00Z"), "u1", ID)).toEqual({ ok: true });
  });
  it("past expiry + grace: OFFER_EXPIRED 409", async () => {
    expect(await checkOfferOrderStillPayable(mk("2026-12-04T00:25:01Z"), "u1", ID)).toEqual({ ok: false, code: "OFFER_EXPIRED", status: 409 });
  });
  it("lookup error, different offer, bad dates: fail closed 503", async () => {
    expect(await checkOfferOrderStillPayable(mk("2026-12-04T00:01:00Z", undefined, { message: "x" }), "u1", ID)).toMatchObject({ ok: false, status: 503 });
    expect(await checkOfferOrderStillPayable(mk("2026-12-04T00:01:00Z", undefined, null, "22222222-2222-4222-8222-222222222222"), "u1", ID)).toMatchObject({ ok: false, status: 503 });
    expect(await checkOfferOrderStillPayable(mk("garbage"), "u1", ID)).toMatchObject({ ok: false, status: 503 });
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
    // A subscription checkout of the same offer: its mandate id must never be handed to the one-time sheet.
    expect(reusableOfferOrder({ ...o, provider_order_id: "sub_1" }, 49900, "test")).toBeNull();
    expect(reusableOfferOrder(o, 47900, "test")).toBeNull();
    expect(reusableOfferOrder(o, 49900, "live")).toBeNull();
    expect(reusableOfferOrder({ ...o, provider_order_id: null }, 49900, "test")).toBeNull();
    expect(reusableOfferOrder(null, 49900, "test")).toBeNull();
  });
});
