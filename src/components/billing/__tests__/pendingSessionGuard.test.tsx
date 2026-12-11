// @vitest-environment jsdom
// The client guard in verify() must never be the thing that leaves a paying user on the pending panel.
//
// A UPI payment takes the buyer out of the app and back, and the session read can come back empty exactly
// then. Before this, that empty read called pending() and returned without ever sending the request, so a
// captured payment sat behind "Payment confirmation pending" forever with no server record of why.
import { describe, it, expect, vi, afterEach } from "vitest";
import { openRazorpayCheckout } from "@/lib/billing/razorpay";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: vi.fn(), auth: { getSession: mocks.session } }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  delete (window as any).Razorpay;
});

function setup(sessionResponses: any[]) {
  vi.stubEnv("NEXT_PUBLIC_BILLING_ENABLED", "true");
  vi.stubEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_live_fixture");
  let i = 0;
  mocks.session.mockImplementation(async () => {
    const next = sessionResponses[Math.min(i, sessionResponses.length - 1)];
    i += 1;
    return { data: { session: next } };
  });
  let opts: any;
  const modal: any = { open: vi.fn(), on: vi.fn() };
  (window as any).Razorpay = class {
    constructor(o: any) {
      opts = o;
      return modal;
    }
  };
  return { getOpts: () => opts };
}

// A Response body can only be read once, so each test gets its own.
const ORDER_OK = () => new Response(JSON.stringify({ orderId: "order_a", amount: 29900, currency: "INR" }), { status: 200 });
const VERIFY_OK = () => new Response(JSON.stringify({ success: true, verified: true }), { status: 200 });
const VERIFY_401 = () => new Response(JSON.stringify({ error: "Invalid user session token" }), { status: 401 });
const HANDLER = { razorpay_order_id: "order_a", razorpay_payment_id: "pay_a", razorpay_signature: "memory-only" };

describe("verify() when the session read comes back empty", () => {
  it("re-reads once and sends the verify anyway, instead of sitting on pending with no request", async () => {
    const { getOpts } = setup([null, null]);
    const fetcher = vi.fn().mockResolvedValueOnce(ORDER_OK()).mockResolvedValueOnce(VERIFY_OK());
    vi.stubGlobal("fetch", fetcher);
    const onPending = vi.fn();
    const onSuccess = vi.fn();
    await openRazorpayCheckout({ userId: "account-a", authToken: "token-a", planCode: "weekly", onPending, onSuccess });
    await getOpts().handler(HANDLER);

    // order + verify: the request was actually made.
    expect(fetcher.mock.calls.map((c) => c[0])).toEqual(["/api/billing/razorpay/order", "/api/billing/razorpay/verify"]);
    // It falls back to the token captured at checkout start when the session cannot supply one.
    expect((fetcher.mock.calls[1][1] as any).headers.Authorization).toBe("Bearer token-a");
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });

  it("uses the session token when the re-read finds it", async () => {
    const { getOpts } = setup([null, { user: { id: "account-a" }, access_token: "fresh-token" }]);
    const fetcher = vi.fn().mockResolvedValueOnce(ORDER_OK()).mockResolvedValueOnce(VERIFY_OK());
    vi.stubGlobal("fetch", fetcher);
    await openRazorpayCheckout({ userId: "account-a", authToken: "stale-token", planCode: "weekly", onPending: vi.fn(), onSuccess: vi.fn() });
    await getOpts().handler(HANDLER);
    expect((fetcher.mock.calls[1][1] as any).headers.Authorization).toBe("Bearer fresh-token");
  });

  it("a 401 from the server lands on the pending panel, with the request made and the reason recorded server-side", async () => {
    const { getOpts } = setup([null, null]);
    const fetcher = vi.fn().mockResolvedValueOnce(ORDER_OK()).mockResolvedValueOnce(VERIFY_401());
    vi.stubGlobal("fetch", fetcher);
    const onPending = vi.fn();
    const onSuccess = vi.fn();
    await openRazorpayCheckout({ userId: "account-a", authToken: "token-a", planCode: "weekly", onPending, onSuccess });
    await getOpts().handler(HANDLER);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(onPending).toHaveBeenCalled();
    expect(onSuccess).not.toHaveBeenCalled();
  });

  it("after a verified payment, a session that is simply gone does not block the success screen", async () => {
    const { getOpts } = setup([{ user: { id: "account-a" }, access_token: "token-a" }, null]);
    const fetcher = vi.fn().mockResolvedValueOnce(ORDER_OK()).mockResolvedValueOnce(VERIFY_OK());
    vi.stubGlobal("fetch", fetcher);
    const onSuccess = vi.fn();
    await openRazorpayCheckout({ userId: "account-a", authToken: "token-a", planCode: "weekly", onPending: vi.fn(), onSuccess });
    await getOpts().handler(HANDLER);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls[0][0]).toMatchObject({ orderId: "order_a", paymentId: "pay_a", verified: true });
  });

  it("a session that now belongs to a DIFFERENT user still blocks the success screen", async () => {
    const { getOpts } = setup([
      { user: { id: "account-a" }, access_token: "token-a" },
      { user: { id: "account-b" }, access_token: "token-b" },
    ]);
    const fetcher = vi.fn().mockResolvedValueOnce(ORDER_OK()).mockResolvedValueOnce(VERIFY_OK());
    vi.stubGlobal("fetch", fetcher);
    const onSuccess = vi.fn();
    const onPending = vi.fn();
    await openRazorpayCheckout({ userId: "account-a", authToken: "token-a", planCode: "weekly", onPending, onSuccess });
    await getOpts().handler(HANDLER);
    expect(onSuccess).not.toHaveBeenCalled();
    expect(onPending).toHaveBeenCalled();
  });
});
