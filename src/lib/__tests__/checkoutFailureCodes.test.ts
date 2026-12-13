// @vitest-environment jsdom
/**
 * The Buy button used to end in silence: a click that never opened the payment sheet left no event behind.
 * These tests pin the one failure hook that fixes that - one stable, groupable code per exit - so a refused
 * order, a missing key and a provider failure are all countable, and the user still gets the same message.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openRazorpayCheckout,
  orderFailureCode,
  paymentFailureCode,
  subscriptionFailureCode,
  CHECKOUT_FAILURE_CODES,
} from "@/lib/billing/razorpay";

describe("checkout failure codes", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fixture_key";
    delete (window as any).Razorpay;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    delete (window as any).Razorpay;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("maps a refused order to ORDER_<server code>", () => {
    expect(orderFailureCode("RAZORPAY_CONFIG_ERROR", 503)).toBe("ORDER_RAZORPAY_CONFIG_ERROR");
    expect(orderFailureCode("rate_limited", 429)).toBe("ORDER_RATE_LIMITED");
    expect(orderFailureCode("PLAN-CHECK unavailable", 503)).toBe("ORDER_PLAN_CHECK_UNAVAILABLE");
  });

  it("falls back to ORDER_HTTP_<status> when the route sends no code", () => {
    expect(orderFailureCode(undefined, 500)).toBe("ORDER_HTTP_500");
    expect(orderFailureCode("", 502)).toBe("ORDER_HTTP_502");
    expect(orderFailureCode(42, 503)).toBe("ORDER_HTTP_503");
  });

  it("maps a subscription refusal the same way, under its own prefix", () => {
    expect(subscriptionFailureCode("SUBSCRIPTION_CONFIG_ERROR", 503)).toBe(
      "SUBSCRIPTION_SUBSCRIPTION_CONFIG_ERROR",
    );
    expect(subscriptionFailureCode(undefined, 500)).toBe("SUBSCRIPTION_HTTP_500");
  });

  it("maps the provider's own payment error to PAYMENT_FAILED_<code>", () => {
    expect(paymentFailureCode({ code: "BAD_REQUEST_ERROR" })).toBe("PAYMENT_FAILED_BAD_REQUEST_ERROR");
    expect(paymentFailureCode({ reason: "payment_failed" })).toBe("PAYMENT_FAILED_PAYMENT_FAILED");
    expect(paymentFailureCode(undefined)).toBe(CHECKOUT_FAILURE_CODES.PAYMENT_FAILED);
    expect(paymentFailureCode({ code: "with spaces & symbols!" })).toBe("PAYMENT_FAILED_WITH_SPACES___SYMBOLS_");
  });

  it("reports NO_KEY when the public key is missing, and still shows the message", async () => {
    delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    const onFailure = vi.fn();
    const onError = vi.fn();
    await openRazorpayCheckout({ authToken: "fixture_token", onFailure, onError });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith("NO_KEY", "Payments not enabled. Razorpay is not configured.");
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("reports ORDER_<code> when the order route refuses, so a config outage is countable", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: "Payment configuration error", code: "RAZORPAY_CONFIG_ERROR" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const onFailure = vi.fn();
    await openRazorpayCheckout({ authToken: "fixture_token", planCode: "monthly", onFailure, onError: vi.fn() });
    expect(onFailure).toHaveBeenCalledWith("ORDER_RAZORPAY_CONFIG_ERROR", "Payment configuration error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reports ORDER_NETWORK when the order call throws", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("Failed to fetch");
      }),
    );
    const onFailure = vi.fn();
    await openRazorpayCheckout({ authToken: "fixture_token", planCode: "monthly", onFailure, onError: vi.fn() });
    expect(onFailure).toHaveBeenCalledWith("ORDER_NETWORK", "Failed to fetch");
  });

  it("a throwing failure hook never breaks the checkout message", async () => {
    const onError = vi.fn();
    await openRazorpayCheckout({
      authToken: "fixture_token",
      onFailure: () => {
        throw new Error("analytics exploded");
      },
      onError,
    });
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
