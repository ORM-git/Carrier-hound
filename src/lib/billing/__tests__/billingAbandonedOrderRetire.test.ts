// @vitest-environment jsdom
// Row 278 (2 Jan 2027): the prepaid checkout retires the order it opened when the reader walks away, and the auto-renew
// checkout never did. An abandoned subscription checkout therefore left a `created` row and a live Razorpay mandate that
// nothing would ever close, because the daily sweep that would have caught it is off.
//
// This pins the sheet-close half: the client calls the cancel route with the mandate id the subscription checkout opened.
// The route closes the mandate at Razorpay before the row and answers 409 when the mandate is authorised, so a paid
// mandate is not ended by the dismiss that follows it - the second cell below holds that rule.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Call = { url: string; body: any };
const calls: Call[] = [];
let lastOptions: any = null;

class FakeRazorpay {
  constructor(options: any) {
    lastOptions = options;
  }
  on() {}
  open() {}
}

beforeEach(() => {
  calls.length = 0;
  lastOptions = null;
  process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
  process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
  process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_key";
  (window as any).Razorpay = FakeRazorpay;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any, init?: any) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (String(url).includes("/api/billing/razorpay/subscription")) {
        return { ok: true, json: async () => ({ subscriptionId: "sub_1", keyId: "rzp_test_key" }) } as any;
      }
      return { ok: true, json: async () => ({ cancelled: true }) } as any;
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as any).Razorpay;
  delete process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;
  delete process.env.NEXT_PUBLIC_BILLING_ENABLED;
  delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
});

const cancels = () => calls.filter((c) => c.url === "/api/billing/orders/cancel");

describe("an abandoned auto-renew checkout", () => {
  it("closing the auto-renew sheet retires the mandate it opened", async () => {
    const { openRazorpaySubscription } = await import("@/lib/billing/razorpay");
    const opened = openRazorpaySubscription({ planCode: "monthly", authToken: "tok" });
    await vi.waitFor(() => expect(lastOptions).not.toBeNull());

    lastOptions.modal.ondismiss();
    await opened;

    // Waited for, not read once: the retirement is fire-and-forget by design (it must never block the reader's screen),
    // so asserting straight after `await opened` would be a race that passes or fails on timing rather than on behaviour.
    await vi.waitFor(() => expect(cancels().map((c) => c.body.providerOrderId)).toEqual(["sub_1"]));
  });

  it("a payment that reached the handler is never retired by the dismiss that follows", async () => {
    const { openRazorpaySubscription } = await import("@/lib/billing/razorpay");
    const opened = openRazorpaySubscription({ planCode: "monthly", authToken: "tok" });
    await vi.waitFor(() => expect(lastOptions).not.toBeNull());

    // The handler runs: the mandate is authorised, so the sheet's later dismiss is not an abandonment.
    lastOptions.handler({ razorpay_subscription_id: "sub_1", razorpay_payment_id: "pay_1" });
    lastOptions.modal.ondismiss();
    await opened;

    expect(cancels()).toEqual([]);
  });
});
