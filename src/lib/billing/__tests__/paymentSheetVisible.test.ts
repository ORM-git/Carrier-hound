// @vitest-environment jsdom
// Owner-facing gap, 19 Dec: a payment_started is recorded when the server creates the order, and the next thing
// analytics can see is paid or failed. Everything in between was invisible, so an abandoned checkout could not be
// told apart from a sheet that never rendered. These pin the two facts the watcher is allowed to report, and that it
// settles exactly once per attempt.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchForPaymentSheet } from "@/lib/billing/razorpay";

beforeEach(() => {
  vi.useFakeTimers();
  document.body.replaceChildren();
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the payment sheet watcher", () => {
  it("reports the sheet visible once a Razorpay frame is on the page", () => {
    const onSheetVisible = vi.fn();
    const onSheetNotVisible = vi.fn();
    watchForPaymentSheet({ onSheetVisible, onSheetNotVisible });

    const frame = document.createElement("iframe");
    frame.src = "https://api.razorpay.com/v1/checkout/public";
    document.body.appendChild(frame);

    vi.advanceTimersByTime(500);
    expect(onSheetVisible).toHaveBeenCalledTimes(1);
    expect(onSheetNotVisible).not.toHaveBeenCalled();

    // Once settled, later ticks and a second frame change nothing.
    document.body.replaceChildren();
    vi.advanceTimersByTime(10000);
    expect(onSheetVisible).toHaveBeenCalledTimes(1);
    expect(onSheetNotVisible).not.toHaveBeenCalled();
  });

  it("reports the wait it observed, once, when no sheet ever appears", () => {
    const onSheetVisible = vi.fn();
    const onSheetNotVisible = vi.fn();
    watchForPaymentSheet({ onSheetVisible, onSheetNotVisible });

    vi.advanceTimersByTime(9000);
    expect(onSheetNotVisible).toHaveBeenCalledTimes(1);
    expect(onSheetVisible).not.toHaveBeenCalled();
    const waited = onSheetNotVisible.mock.calls[0][0];
    expect(waited).toBeGreaterThanOrEqual(8000);

    // No burst: the timer is done.
    vi.advanceTimersByTime(30000);
    expect(onSheetNotVisible).toHaveBeenCalledTimes(1);
  });

  it("counts the standard-checkout container as the sheet too", () => {
    const onSheetVisible = vi.fn();
    watchForPaymentSheet({ onSheetVisible, onSheetNotVisible: vi.fn() });
    const container = document.createElement("div");
    container.className = "razorpay-container";
    document.body.appendChild(container);
    vi.advanceTimersByTime(500);
    expect(onSheetVisible).toHaveBeenCalledTimes(1);
  });
});
