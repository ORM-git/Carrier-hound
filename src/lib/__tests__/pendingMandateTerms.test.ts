import { describe, it, expect, vi } from "vitest";
import { resolvePendingMandates, recoverFromPendingConflict } from "../billing/pendingMandate";

/**
 * A pending checkout is reused only for the same terms. The terms are compared against what the pending order
 * stored: a mandate created against the discounted Razorpay plan must not be reused for a full-price request
 * (the two share a plan code, so the plan id is what tells them apart), and one created for UPI must not be
 * reused for a card request. Absent on both sides is a match, which is what every row written before these
 * fields existed looks like. A mandate that is not reused is retired, so the buyer never waits for its window.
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

const admin = (row: any, writes: any[] = []) => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
    update: (values: any) => {
      writes.push(values);
      return chain;
    },
    then: (r: any) => r({ data: [{ id: row?.id }], error: null }),
  };
  return {
    from: () => chain,
    rpc: async (fn: string, args: any) => {
      writes.push({ fn, args });
      return { data: { success: true }, error: null };
    },
  };
};

/**
 * Razorpay's side of one mandate. `states` are the answers to successive reads of it, the last one repeating.
 */
const provider = (states: Array<{ status: string; paid_count?: number }>, opts: { cancelOk?: boolean } = {}) => {
  const calls: string[] = [];
  let read = 0;
  const fetchFn = vi.fn(async (url: any) => {
    const path = String(url).replace("https://api.razorpay.com/v1", "");
    calls.push(path);
    const answer = (body: any, status = 200) => new Response(JSON.stringify(body), { status });
    if (path.endsWith("/cancel")) return opts.cancelOk === false ? answer({}, 400) : answer({ status: "cancelled" });
    if (path.startsWith("/invoices")) return answer({ items: [{ status: "paid", payment_id: "pay_1", amount_paid: 79900 }] });
    return answer(states[Math.min(read++, states.length - 1)]);
  });
  return { calls, gateway: { keyId: "test", keySecret: "test", fetchFn: fetchFn as any } };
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

  it.each([
    ["a full-price mandate, then the wheel's plan", { razorpay_plan_id: "plan_full" }, { razorpayPlanId: "plan_discount" }],
    ["a wheel mandate, then the full price", { razorpay_plan_id: "plan_discount" }, { razorpayPlanId: "plan_full" }],
    ["a wheel mandate, then a request that names no plan", { razorpay_plan_id: "plan_discount" }, {}],
    ["a UPI mandate, then a card request", { payment_method: "upi" }, { paymentMethod: "card" }],
  ])("%s: the unpaid mandate is cancelled at Razorpay and a new one may start", async (_label, stored, wanted) => {
    const writes: any[] = [];
    const rzp = provider([{ status: "created", paid_count: 0 }, { status: "cancelled", paid_count: 0 }]);
    const d = await resolve(pendingRow(stored), { ...wanted, supabaseAdmin: admin(pendingRow(stored), writes), gateway: rzp.gateway });
    expect(d.kind).toBe("create");
    expect(rzp.calls).toContain("/subscriptions/sub_pending/cancel");
    expect(writes.map((w) => w.status)).toEqual(["expired"]);
  });

  const otherTerms = { razorpayPlanId: "plan_discount" };
  const fullRow = () => pendingRow({ razorpay_plan_id: "plan_full" });

  it("keeps the old mandate, and starts nothing, when Razorpay does not confirm the cancel", async () => {
    const writes: any[] = [];
    const rzp = provider([{ status: "created", paid_count: 0 }], { cancelOk: false });
    const d = await resolve(fullRow(), { ...otherTerms, supabaseAdmin: admin(fullRow(), writes), gateway: rzp.gateway });
    expect(d).toMatchObject({ kind: "conflict", status: 503, code: "PENDING_MANDATE_UNVERIFIED" });
    expect(writes).toEqual([]);
  });

  it("never cancels a mandate the buyer has already authorised", async () => {
    const rzp = provider([{ status: "authenticated", paid_count: 0 }]);
    const d = await resolve(fullRow(), { ...otherTerms, gateway: rzp.gateway });
    expect(d).toMatchObject({ kind: "conflict", status: 409, code: "SUBSCRIPTION_ALREADY_AUTHORIZED" });
    expect(rzp.calls.some((c) => c.endsWith("/cancel"))).toBe(false);
  });

  it("a payment that lands while the old mandate is being retired is granted, not charged a second time", async () => {
    const writes: any[] = [];
    const rzp = provider([{ status: "created", paid_count: 0 }, { status: "cancelled", paid_count: 1 }]);
    const d = await resolve(fullRow(), { ...otherTerms, supabaseAdmin: admin(fullRow(), writes), gateway: rzp.gateway });
    expect(d).toMatchObject({ kind: "conflict", status: 409, code: "PENDING_MANDATE_RECONCILED" });
    // The grant, and no row retired. The payment's own event is paymentInOurFunnel.test.ts's business.
    expect(writes.filter((w) => w.fn).map((w) => w.fn)).toEqual(["fulfil_subscription_renewal"]);
    expect(writes.some((w) => w.status === "expired")).toBe(false);
  });

  it("a different plan is not a wait: the unpaid mandate is retired and the new plan starts", async () => {
    // Measured on 31 Dec: a reader opened the quarterly sheet, walked away, and was then refused monthly with a
    // 409 and a 30-minute countdown. An un-authorised mandate can never charge, so switching plan retires it.
    const row = pendingRow({ razorpay_plan_id: "plan_discount" });
    const writes: any[] = [];
    const rzp = provider([{ status: "created", paid_count: 0 }, { status: "cancelled", paid_count: 0 }]);
    const d = await resolve(row, {
      planCode: "quarterly",
      razorpayPlanId: "plan_discount",
      supabaseAdmin: admin(row, writes),
      gateway: rzp.gateway,
    });
    expect(d.kind).toBe("create");
    expect(rzp.calls).toContain("/subscriptions/sub_pending/cancel");
    expect(writes.map((w) => w.status)).toEqual(["expired"]);
  });

  it("a different plan still refuses when Razorpay will not confirm the old mandate ended", async () => {
    const row = pendingRow({ razorpay_plan_id: "plan_discount" });
    const writes: any[] = [];
    const rzp = provider([{ status: "created", paid_count: 0 }], { cancelOk: false });
    const d = await resolve(row, {
      planCode: "quarterly",
      razorpayPlanId: "plan_discount",
      supabaseAdmin: admin(row, writes),
      gateway: rzp.gateway,
    });
    expect(d).toMatchObject({ kind: "conflict", status: 503, code: "PENDING_MANDATE_UNVERIFIED" });
    expect(writes).toEqual([]);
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
