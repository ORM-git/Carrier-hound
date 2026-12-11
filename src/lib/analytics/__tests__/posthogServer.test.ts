import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  buildPaymentEventPayload,
  capturePaymentEvent,
  paymentPersonProperties,
  resolvePostHogConfig,
  type PaymentEventInput,
} from "../posthogServer";

const BASE: PaymentEventInput = {
  distinctId: "3f0d6c1e-1111-4222-8333-444455556666",
  event: "payment_completed",
  plan: "pro_monthly",
  kind: "plan",
  mode: "live",
  amountPaise: 79900,
  currency: "inr",
  transactionKey: "order_RZP123",
  personProperties: { is_paid: true, plan: "pro_monthly", paid_at: "2026-12-10T12:30:00.000Z" },
};

const ENV = { NEXT_PUBLIC_POSTHOG_KEY: "phc_test_key", NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com/" };

function okFetch() {
  return vi.fn(async () => ({ ok: true, status: 200 }) as unknown as Response);
}

describe("buildPaymentEventPayload", () => {
  it("pins the payment_completed shape, with person properties and a dedupe insert id", () => {
    const payload = buildPaymentEventPayload(BASE, "phc_test_key");
    expect(payload).toEqual({
      api_key: "phc_test_key",
      event: "payment_completed",
      distinct_id: BASE.distinctId,
      properties: {
        provider: "razorpay",
        plan: "pro_monthly",
        payment_kind: "plan",
        environment: "live",
        $insert_id: "payment_completed:order_RZP123",
        amount: 799,
        currency: "INR",
        $set: { is_paid: true, plan: "pro_monthly", paid_at: "2026-12-10T12:30:00.000Z" },
      },
    });
  });

  it("carries a reason and no person properties on payment_failed", () => {
    const payload = buildPaymentEventPayload(
      { ...BASE, event: "payment_failed", reason: "failed", transactionKey: "pay_RZP9" },
      "phc_test_key",
    );
    const props = payload.properties as Record<string, unknown>;
    expect(payload.event).toBe("payment_failed");
    expect(props.reason).toBe("failed");
    expect(props.$insert_id).toBe("payment_failed:pay_RZP9");
    expect(props).not.toHaveProperty("$set");
  });

  it("never puts an amount or currency on the event when the order carries none", () => {
    const props = buildPaymentEventPayload({ ...BASE, amountPaise: null, currency: null }, "k").properties as Record<
      string,
      unknown
    >;
    expect(props).not.toHaveProperty("amount");
    expect(props).not.toHaveProperty("currency");
  });

  it("sends no email, name, card or free-text field", () => {
    const props = buildPaymentEventPayload(BASE, "k").properties as Record<string, unknown>;
    const keys = Object.keys(props);
    for (const banned of ["email", "name", "card", "vpa", "notes", "phone"]) {
      expect(keys).not.toContain(banned);
    }
  });
});

describe("resolvePostHogConfig", () => {
  it("prefers runtime env bindings and strips the trailing slash from the host", () => {
    expect(resolvePostHogConfig(ENV)).toEqual({ key: "phc_test_key", host: "https://us.i.posthog.com" });
  });

  it("returns null with no project key, so capture is a no-op", () => {
    expect(resolvePostHogConfig({ NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com" })).toBeNull();
  });

  it("defaults the host to US cloud when only the key is set", () => {
    expect(resolvePostHogConfig({ NEXT_PUBLIC_POSTHOG_KEY: "phc_only" })).toEqual({
      key: "phc_only",
      host: "https://us.i.posthog.com",
    });
  });
});

describe("paymentPersonProperties", () => {
  it("sets is_paid, plan and an ISO paid_at", () => {
    expect(paymentPersonProperties("pro_monthly", new Date("2026-12-10T12:30:00.000Z"))).toEqual({
      is_paid: true,
      plan: "pro_monthly",
      paid_at: "2026-12-10T12:30:00.000Z",
    });
  });

  it("falls back to plan unknown rather than sending null", () => {
    expect(paymentPersonProperties(null, new Date("2026-12-10T12:30:00.000Z")).plan).toBe("unknown");
  });
});

describe("capturePaymentEvent", () => {
  let savedKey: string | undefined;
  let savedHost: string | undefined;

  beforeEach(() => {
    savedKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
    savedHost = process.env.NEXT_PUBLIC_POSTHOG_HOST;
    delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_KEY;
    else process.env.NEXT_PUBLIC_POSTHOG_KEY = savedKey;
    if (savedHost === undefined) delete process.env.NEXT_PUBLIC_POSTHOG_HOST;
    else process.env.NEXT_PUBLIC_POSTHOG_HOST = savedHost;
  });

  it("posts the event to /capture/ on the configured host", async () => {
    const fetchFn = okFetch();
    await expect(capturePaymentEvent({ ...BASE, env: ENV, fetchFn })).resolves.toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://us.i.posthog.com/capture/");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(body.api_key).toBe("phc_test_key");
    expect(body.event).toBe("payment_completed");
    expect(body.distinct_id).toBe(BASE.distinctId);
    expect(body.properties.$set.is_paid).toBe(true);
  });

  it("does nothing in test mode - a rehearsal is not a payment", async () => {
    const fetchFn = okFetch();
    await expect(capturePaymentEvent({ ...BASE, mode: "test", env: ENV, fetchFn })).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing without a user id", async () => {
    const fetchFn = okFetch();
    await expect(capturePaymentEvent({ ...BASE, distinctId: null, env: ENV, fetchFn })).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing when the project key is not configured", async () => {
    const fetchFn = okFetch();
    await expect(capturePaymentEvent({ ...BASE, env: {}, fetchFn })).resolves.toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("swallows a network failure instead of breaking the payment response", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;
    await expect(capturePaymentEvent({ ...BASE, env: ENV, fetchFn })).resolves.toBe(false);
  });

  it("reports false on a non-2xx response", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }) as unknown as Response);
    await expect(capturePaymentEvent({ ...BASE, env: ENV, fetchFn })).resolves.toBe(false);
  });
});
