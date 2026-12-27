// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { openRazorpayCheckout, openRazorpaySubscription } from "@/lib/billing/razorpay";

// onOrderCreated feeds the payment_started analytics event: it must fire only after the server created the
// order or subscription, and a throwing callback must never change the checkout.
describe("onOrderCreated analytics hook", () => {
  const env = { ...process.env };
  let opened: any[];

  beforeEach(() => {
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_hook_key_123";
    opened = [];
    (window as any).Razorpay = function (opts: any) {
      opened.push(opts);
      return { open: vi.fn(), on: vi.fn() };
    };
  });
  afterEach(() => {
    process.env = { ...env };
    delete (window as any).Razorpay;
    vi.unstubAllGlobals();
  });

  const orderOk = () => vi.fn().mockImplementation(async () => new Response(JSON.stringify({ orderId: "order_1", amount: 49900, currency: "INR", keyId: "rzp_test_hook_key_123", subscriptionId: "sub_1" }), { status: 200 }));
  const orderFail = () => vi.fn().mockImplementation(async () => new Response(JSON.stringify({ error: "nope" }), { status: 500 }));

  it("order: not called when order creation fails", async () => {
    vi.stubGlobal("fetch", orderFail());
    const onOrderCreated = vi.fn();
    const onError = vi.fn();
    await openRazorpayCheckout({ planCode: "monthly", authToken: "t", onOrderCreated, onError });
    expect(onOrderCreated).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("order: called once after creation and before the modal opens", async () => {
    vi.stubGlobal("fetch", orderOk());
    const calls: string[] = [];
    const onOrderCreated = vi.fn(() => calls.push(`created:${opened.length}`));
    await openRazorpayCheckout({ planCode: "monthly", authToken: "t", onOrderCreated });
    expect(onOrderCreated).toHaveBeenCalledTimes(1);
    expect(calls[0]).toBe("created:0");
    expect(opened).toHaveLength(1);
  });

  it("order: a throwing callback does not stop the checkout or report an error", async () => {
    vi.stubGlobal("fetch", orderOk());
    const onError = vi.fn();
    await openRazorpayCheckout({ planCode: "monthly", authToken: "t", onOrderCreated: () => { throw new Error("analytics down"); }, onError });
    expect(onError).not.toHaveBeenCalled();
    expect(opened).toHaveLength(1);
  });

  it("subscription: not called on failure, called once on success, throw is harmless", async () => {
    const consent = { agreed: true, version: "v", timestamp: new Date().toISOString() } as any;
    vi.stubGlobal("fetch", orderFail());
    const a = vi.fn();
    await openRazorpaySubscription({ planCode: "monthly", consent, authToken: "t", onOrderCreated: a, onError: vi.fn() });
    expect(a).not.toHaveBeenCalled();

    vi.stubGlobal("fetch", orderOk());
    const b = vi.fn();
    await openRazorpaySubscription({ planCode: "monthly", consent, authToken: "t", onOrderCreated: b });
    expect(b).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(1);

    const onError = vi.fn();
    await openRazorpaySubscription({ planCode: "monthly", consent, authToken: "t", onOrderCreated: () => { throw new Error("x"); }, onError });
    expect(onError).not.toHaveBeenCalled();
    expect(opened).toHaveLength(2);
  });
});
