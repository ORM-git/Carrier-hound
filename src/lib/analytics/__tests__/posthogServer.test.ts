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

/**
 * Minimal Supabase stand-in for the failed_events dead-letter path: enough of the query builder for
 * recordFailedEvent (select -> eq -> maybeSingle, then insert -> select -> maybeSingle). Rows stay plain
 * objects so a test can assert exactly what was written for replay.
 */
function fakeSupabase() {
  const rows: any[] = [];
  const client: any = {
    from(table: string) {
      if (table !== "failed_events") throw new Error(`unexpected table: ${table}`);
      const filters: Record<string, any> = {};
      const builder: any = {
        select: () => builder,
        eq: (key: string, value: any) => {
          filters[key] = value;
          return builder;
        },
        maybeSingle: async () => ({
          data: rows.find((row) => Object.entries(filters).every(([k, v]) => row[k] === v)) ?? null,
          error: null,
        }),
        insert: (row: any) => {
          const stored = { ...row, id: `fe-${rows.length + 1}` };
          rows.push(stored);
          const inserted: any = {
            select: () => inserted,
            maybeSingle: async () => ({ data: { id: stored.id }, error: null }),
          };
          return inserted;
        },
      };
      return builder;
    },
  };
  return { client, rows };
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
        order_id: "order_RZP123",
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
    vi.unstubAllGlobals();
  });

  it("posts the event to /capture/ on the configured host", async () => {
    const fetchFn = okFetch();
    const result = await capturePaymentEvent({ ...BASE, env: ENV, fetchFn });
    expect(result.ok).toBe(true);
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

  it("does nothing in test mode - a rehearsal is not a payment, so nothing is recorded", async () => {
    const fetchFn = okFetch();
    const { client, rows } = fakeSupabase();
    const result = await capturePaymentEvent({ ...BASE, mode: "test", env: ENV, fetchFn, supabaseClient: client });
    expect(result).toMatchObject({ ok: false, code: "test_mode" });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(rows).toHaveLength(0);
  });

  it("does nothing without a user id", async () => {
    const fetchFn = okFetch();
    const result = await capturePaymentEvent({ ...BASE, distinctId: null, env: ENV, fetchFn, recordFailure: false });
    expect(result).toMatchObject({ ok: false, code: "no_distinct_id" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("does nothing when the project key is not configured", async () => {
    const fetchFn = okFetch();
    const result = await capturePaymentEvent({ ...BASE, env: {}, fetchFn, recordFailure: false });
    expect(result).toMatchObject({ ok: false, code: "no_project_key" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("returns the failure instead of breaking the payment response on a network error", async () => {
    const fetchFn = vi.fn(async () => {
      throw new Error("socket hang up");
    }) as unknown as typeof fetch;
    const result = await capturePaymentEvent({ ...BASE, env: ENV, fetchFn, recordFailure: false });
    expect(result).toMatchObject({ ok: false, code: "network_error", reason: "socket hang up" });
  });

  it("reports the HTTP status when PostHog rejects the capture", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }) as unknown as Response);
    const result = await capturePaymentEvent({ ...BASE, env: ENV, fetchFn, recordFailure: false });
    expect(result).toMatchObject({ ok: false, code: "http_error", status: 401 });
  });

  describe("a payment PostHog never accepted", () => {
    it("is recorded through failed_events so the replay path can recover it", async () => {
      const fetchFn = vi.fn(async () => ({ ok: false, status: 500 }) as unknown as Response);
      const { client, rows } = fakeSupabase();

      const result = await capturePaymentEvent({ ...BASE, env: ENV, fetchFn, supabaseClient: client });

      expect(result.ok).toBe(false);
      expect(result.failedEventId).toBe("fe-1");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        source: "posthog_capture",
        event_id: "payment_completed:order_RZP123",
        status: "pending",
        attempts: 1,
      });
      expect(rows[0].payload).toMatchObject({
        event: "payment_completed",
        distinct_id: BASE.distinctId,
        plan: "pro_monthly",
        kind: "plan",
        mode: "live",
        amount_paise: 79900,
        currency: "inr",
        transaction_key: "order_RZP123",
        error_code: "http_error",
      });
      expect(String(rows[0].error)).toContain("http_error");
    });

    it("records a timeout the same way", async () => {
      const timeoutErr = Object.assign(new Error("The operation timed out."), { name: "TimeoutError" });
      const fetchFn = vi.fn(async () => {
        throw timeoutErr;
      }) as unknown as typeof fetch;
      const { client, rows } = fakeSupabase();

      const result = await capturePaymentEvent({ ...BASE, env: ENV, fetchFn, supabaseClient: client });

      expect(result).toMatchObject({ ok: false, code: "timeout" });
      expect(rows).toHaveLength(1);
      expect(rows[0].payload.error_code).toBe("timeout");
    });

    it("does not write a second row while replaying one", async () => {
      const fetchFn = vi.fn(async () => ({ ok: false, status: 500 }) as unknown as Response);
      const { client, rows } = fakeSupabase();

      const result = await capturePaymentEvent({
        ...BASE,
        env: ENV,
        fetchFn,
        supabaseClient: client,
        recordFailure: false,
      });

      expect(result.ok).toBe(false);
      expect(result.failedEventId).toBeUndefined();
      expect(rows).toHaveLength(0);
    });
  });
});
