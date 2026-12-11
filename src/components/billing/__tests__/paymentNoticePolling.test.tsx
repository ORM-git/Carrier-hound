// @vitest-environment jsdom
// The pending panel checks the ORDER itself, within bounds: every 3s for 60s, visible tabs only, and never
// after it unmounts or once it has an answer. It must never produce a success from a failed verify.
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import Notice from "../PaymentProcessingNotice";

const mocks = vi.hoisted(() => ({ getSession: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: vi.fn(), auth: { getSession: mocks.getSession } }),
}));

const PAYMENT = { orderId: "order_a", paymentId: "pay_a", retry: vi.fn(async () => {}) };

function statusResponse(body: any, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
  PAYMENT.retry = vi.fn(async () => {});
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

const flush = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

describe("pending panel order check", () => {
  it("checks the order every 3 seconds", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await flush();
    expect(fetcher).toHaveBeenCalledTimes(0);

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe("/api/billing/razorpay/order-status?id=order_a");
    expect((fetcher.mock.calls[0][1] as any).headers.Authorization).toBe("Bearer tok");

    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("swaps to a confirmed state that names the plan and the end date, and stops checking", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) =>
      statusResponse({ status: "paid", paid: true, planName: "Monthly", periodEnd: "2027-01-09T05:00:00.000Z" })
    );
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    const confirmed = screen.getByTestId("payment-confirmed");
    expect(confirmed.textContent).toContain("Payment received");
    expect(confirmed.textContent).toContain("Monthly is active.");
    expect(confirmed.textContent).toContain("9 Jan 2027");
    expect(screen.getByRole("link", { name: "See your plan in settings" }).getAttribute("href")).toBe("/settings?tab=billing");
    // No navigation and no verify: the poll only adds information.
    expect(PAYMENT.retry).not.toHaveBeenCalled();
    expect(screen.queryByText("Payment confirmation pending")).toBeNull();

    const calls = fetcher.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(fetcher).toHaveBeenCalledTimes(calls);
  });

  it("stops at 60 seconds and says plainly that the payment has not reached us", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });

    expect(screen.getByTestId("payment-not-received").textContent).toContain("We have not received confirmation of this payment yet");
    expect(screen.getByTestId("payment-not-received").textContent).toContain("order_a");
    // The manual path stays, and it is the only thing that can still be pressed.
    expect(screen.getByRole("button", { name: "Check payment status" })).toBeTruthy();

    const calls = fetcher.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
    expect(fetcher).toHaveBeenCalledTimes(calls);
  });

  it("does not check while the tab is hidden", async () => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("pauses the 60 second budget while hidden, so a buyer who backgrounds the tab still gets checked", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Backgrounded for two minutes: no requests, and the budget is not spent.
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("payment-not-received")).toBeNull();

    // Back in view: it checks again straight away rather than reporting nothing was received.
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("payment-not-received")).toBeNull();

    // And it keeps its remaining budget instead of expiring on the wall clock.
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("hidden time never counts: 60 seconds of visible time is still required to give up", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(fetcher).toHaveBeenCalledTimes(2);

    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(600000); });
    expect(screen.queryByTestId("payment-not-received")).toBeNull();

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    // Back in view with budget left: it must not have given up on the wall clock alone.
    expect(screen.queryByTestId("payment-not-received")).toBeNull();
    // Visible again: the remaining ~54s of budget runs, then it gives up honestly.
    await act(async () => { await vi.advanceTimersByTimeAsync(60000); });
    expect(screen.getByTestId("payment-not-received").textContent).toContain("We have not received confirmation");
  });

  it("stops when the panel unmounts", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any) => statusResponse({ status: "created", paid: false }));
    vi.stubGlobal("fetch", fetcher);
    const { unmount } = render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("a failed check changes nothing: the panel still waits and the manual button still works", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: any): Promise<Response> => { throw new Error("offline"); });
    vi.stubGlobal("fetch", fetcher);
    render(<Notice payment={PAYMENT} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(screen.getByText("Payment confirmation pending")).toBeTruthy();
    expect(screen.queryByTestId("payment-confirmed")).toBeNull();
    screen.getByRole("button", { name: "Check payment status" }).click();
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(PAYMENT.retry).toHaveBeenCalledTimes(1);
  });
});
