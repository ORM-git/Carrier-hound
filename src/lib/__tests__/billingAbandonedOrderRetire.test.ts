// @vitest-environment jsdom
// 23 Dec 2026: a reader who closes the Razorpay sheet used to leave `payment_orders` at `created` forever. Nothing
// retires such a row in production - the abandoned-order sweep is off (its workflow step needs provider keys the repo
// does not have) - so the pricing page kept telling that reader a payment was unconfirmed, for an order no process
// would ever pick up. These cells pin the client half: the moment the attempt ends without a payment, the browser
// retires the order through the same route the Cancel button uses.
//
// Each assertion is an observable side effect (a request with a body and a header), not a call count, so a cell cannot
// pass on a path that never reached the route. The suite fails with the retirement call removed from each of the three
// ends (dismiss, failure, sheet never rendered) and with the confirmationStarted guard inverted.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { openRazorpayCheckout } from "@/lib/billing/razorpay";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: mocks.session } }),
}));

const ORDER = "order_abandoned_1";
const TOKEN = "fixture-token";

function cancelCalls(fetcher: ReturnType<typeof vi.fn>) {
  return fetcher.mock.calls.filter((c) => c[0] === "/api/billing/orders/cancel");
}

async function mountCheckout(
  handlers: {
    onDismiss?: () => void;
    onError?: (e: Error) => void;
    onPending?: (p: any) => void;
    onSuccess?: (s: any) => void;
    verifyResponse?: () => Response;
  } = {},
) {
  let captured: any = null;
  const events: Record<string, (payload?: any) => void> = {};
  (window as any).Razorpay = class {
    constructor(options: any) {
      captured = options;
    }
    open() {}
    on(event: string, handler: (payload?: any) => void) {
      events[event] = handler;
    }
  };

  const fetcher = vi.fn(async (url: string, _init?: any) => {
    if (url === "/api/billing/razorpay/order") {
      return new Response(JSON.stringify({ orderId: ORDER, amount: 49900, currency: "INR", keyId: "rzp_live_fixture" }), {
        status: 200,
      });
    }
    if (url === "/api/billing/razorpay/verify") {
      return handlers.verifyResponse ? handlers.verifyResponse() : new Response(JSON.stringify({ verified: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ cancelled: true }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetcher);

  await openRazorpayCheckout({ planCode: "monthly", authToken: TOKEN, ...handlers });
  return { options: captured, events, fetcher };
}

describe("an abandoned checkout retires its own order", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_BILLING_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_live_fixture");
    mocks.session.mockReset().mockResolvedValue({ data: { session: { access_token: TOKEN } } });
    delete (window as any).Razorpay;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
    delete (window as any).Razorpay;
  });

  it("closing the sheet retires the order it created, by the provider order id, as the signed-in reader", async () => {
    const onDismiss = vi.fn();
    const { options, fetcher } = await mountCheckout({ onDismiss });

    options.modal.ondismiss();
    await vi.waitFor(() => expect(cancelCalls(fetcher)).toHaveLength(1));

    const [, init] = cancelCalls(fetcher)[0];
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    // The provider's id, because it is the only id the checkout client is ever given.
    expect(JSON.parse(init.body)).toEqual({ providerOrderId: ORDER });
    // The reader's own screen still gets its callback.
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("a failed payment retires the order as well, and the reader still sees the failure", async () => {
    const onError = vi.fn();
    const { events, fetcher } = await mountCheckout({ onError });

    events["payment.failed"]({ error: { description: "Card declined", reason: "payment_failed" } });
    await vi.waitFor(() => expect(cancelCalls(fetcher)).toHaveLength(1));

    expect(JSON.parse(cancelCalls(fetcher)[0][1].body)).toEqual({ providerOrderId: ORDER });
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toBe("Card declined");
  });

  it("a sheet that never renders retires the order: nothing can have been charged on it", async () => {
    vi.useFakeTimers();
    const { fetcher } = await mountCheckout({});

    // watchForPaymentSheet gives up after SHEET_VISIBLE_TIMEOUT_MS (8s) of polling with no Razorpay frame.
    await vi.advanceTimersByTimeAsync(8_500);
    await vi.waitFor(() => expect(cancelCalls(fetcher)).toHaveLength(1));
    expect(JSON.parse(cancelCalls(fetcher)[0][1].body)).toEqual({ providerOrderId: ORDER });
  });

  it("a payment that reached the handler is never retired by the dismiss that follows", async () => {
    // The handler ran and verification came back unresolved: the money may have moved, so the row must stay put for
    // the retry path and the webhook to settle.
    const onPending = vi.fn();
    const { options, fetcher } = await mountCheckout({
      onPending,
      verifyResponse: () => new Response(JSON.stringify({ code: "PAYMENT_NOT_CAPTURED" }), { status: 400 }),
    });

    await options.handler({
      razorpay_order_id: ORDER,
      razorpay_payment_id: "pay_1",
      razorpay_signature: "fixture-signature",
    });
    expect(onPending).toHaveBeenCalled();

    options.modal.ondismiss();
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelCalls(fetcher)).toHaveLength(0);
  });

  it("retirement never blocks or breaks the reader's screen when it fails", async () => {
    const onDismiss = vi.fn();
    const { options, fetcher } = await mountCheckout({ onDismiss });
    // Make the retire request itself fail: the reader's dismiss must still land.
    fetcher.mockImplementation(async (url: string) => {
      if (url === "/api/billing/orders/cancel") throw new Error("network down");
      return new Response(JSON.stringify({}), { status: 200 });
    });

    expect(() => options.modal.ondismiss()).not.toThrow();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(cancelCalls(fetcher)).toHaveLength(1);
  });
});
