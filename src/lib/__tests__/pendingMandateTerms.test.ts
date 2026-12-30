import { describe, it, expect, vi } from "vitest";
import { resolvePendingMandates, recoverFromPendingConflict } from "../billing/pendingMandate";

/**
 * A pending checkout is reused only for the same terms. The terms are compared against what the pending order
 * stored: a mandate created against the discounted Razorpay plan must not be reused for a full-price request
 * (the two share a plan code, so the plan id is what tells them apart), and one created for UPI must not be
 * reused for a card request. Absent on both sides is a match, which is what every row written before these
 * fields existed looks like.
 */

const pendingRow = (metadata: Record<string, any> = {}, over: Record<string, any> = {}) => ({
  id: "po_pending",
  provider: "razorpay",
  provider_order_id: "sub_pending",
  plan_code: "monthly",
  mode: "live",
  created_at: new Date().toISOString(),
  metadata: { expire_by: Math.floor(Date.now() / 1000) + 900, ...metadata },
  ...over,
});

const admin = (row: any) => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
    update: () => chain,
    then: (r: any) => r({ error: null }),
  };
  return { from: () => chain };
};

// The pending row is authorisable, so nothing may reach the provider in these cases.
const gateway = () => {
  const fetchFn = vi.fn(async () => {
    throw new Error("the provider must not be called for an authorisable pending mandate");
  });
  return { keyId: "test", keySecret: "test", fetchFn: fetchFn as any };
};

const resolve = (row: any, extra: Record<string, any> = {}) =>
  resolvePendingMandates({
    supabaseAdmin: admin(row),
    userId: "u1",
    planCode: "monthly",
    mode: "live",
    gateway: gateway(),
    ...extra,
  });

describe("pending mandate reuse matches the terms the customer was shown", () => {
  it("reuses a pending mandate when neither side declares terms (unchanged behaviour)", async () => {
    const d = await resolve(pendingRow());
    expect(d.kind).toBe("reuse");
  });

  it("reuses it when the Razorpay plan and the method match", async () => {
    const d = await resolve(pendingRow({ razorpay_plan_id: "plan_discount", payment_method: "upi" }), {
      razorpayPlanId: "plan_discount",
      paymentMethod: "UPI",
    });
    expect(d.kind).toBe("reuse");
  });

  it("refuses to reuse a discounted-plan mandate for a full-price request on the same plan code", async () => {
    const d = await resolve(pendingRow({ razorpay_plan_id: "plan_discount" }), { razorpayPlanId: "plan_full" });
    expect(d.kind).toBe("conflict");
    if (d.kind !== "conflict") return;
    expect(d.status).toBe(409);
    expect(d.code).toBe("PENDING_SUBSCRIPTION_OTHER_TERMS");
    expect(d.error).not.toMatch(/plan_discount|plan_full/); // the refusal names neither plan id
  });

  it("refuses to reuse a discounted-plan mandate for a request that names no plan", async () => {
    const d = await resolve(pendingRow({ razorpay_plan_id: "plan_discount" }));
    expect(d.kind).toBe("conflict");
    if (d.kind !== "conflict") return;
    expect(d.code).toBe("PENDING_SUBSCRIPTION_OTHER_TERMS");
  });

  it("refuses to reuse a mandate created for another payment method", async () => {
    const d = await resolve(pendingRow({ payment_method: "upi" }), { paymentMethod: "card" });
    expect(d.kind).toBe("conflict");
    if (d.kind !== "conflict") return;
    expect(d.code).toBe("PENDING_SUBSCRIPTION_OTHER_TERMS");
  });

  it("still answers OTHER_PLAN when the plan itself differs", async () => {
    const d = await resolve(pendingRow({ razorpay_plan_id: "plan_discount" }), {
      planCode: "quarterly",
      razorpayPlanId: "plan_discount",
    });
    expect(d.kind).toBe("conflict");
    if (d.kind !== "conflict") return;
    expect(d.code).toBe("PENDING_SUBSCRIPTION_OTHER_PLAN");
  });

  it("the recovery path refuses a different-terms row and reuses a matching one", async () => {
    const conflictRow = await recoverFromPendingConflict({
      supabaseAdmin: admin(pendingRow({ razorpay_plan_id: "plan_discount" })),
      userId: "u1",
      planCode: "monthly",
      mode: "live",
      orphanSubscriptionId: "sub_orphan",
      razorpayPlanId: "plan_full",
      gateway: gateway(),
    });
    expect(conflictRow.kind).toBe("conflict");
    if (conflictRow.kind === "conflict") expect(conflictRow.code).toBe("PENDING_SUBSCRIPTION_EXISTS");

    const reuseRow = await recoverFromPendingConflict({
      supabaseAdmin: admin(pendingRow({ razorpay_plan_id: "plan_discount", payment_method: "card" })),
      userId: "u1",
      planCode: "monthly",
      mode: "live",
      orphanSubscriptionId: "sub_orphan",
      razorpayPlanId: "plan_discount",
      paymentMethod: "card",
      gateway: gateway(),
    });
    expect(reuseRow.kind).toBe("reuse");
  });
});
