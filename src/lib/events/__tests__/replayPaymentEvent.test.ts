import { describe, it, expect, vi, afterEach } from "vitest";
import { replayFailedEvents } from "../failedEvents";

const ENV = {
  NEXT_PUBLIC_POSTHOG_KEY: "phc_test_key",
  NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
};

const ORDER_ROW = {
  user_id: "4f635397-cd49-4cae-a237-1405cf21f358",
  plan_code: "pro_monthly",
  addon_code: null,
  amount_paise: 49900,
  currency: "INR",
  provider_order_id: "order_REPLAY1",
};

/**
 * A query builder that can be chained (select/eq/order/limit/...) and awaited, like the real client, plus the
 * one-row shape the replay code reads with maybeSingle().
 */
function makeQuery(result: { data: any; error: any }) {
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    neq: () => builder,
    in: () => builder,
    lte: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => ({
      data: Array.isArray(result.data) ? result.data[0] ?? null : result.data,
      error: result.error,
    }),
    then: (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

/**
 * Supabase stand-in for a replay run: one pending failed_events row, no webhook receipt yet, an order row to
 * read plan/amount from, and an RPC result the test chooses. Updates are collected so a test can assert how
 * the row was left.
 */
function fakeClient(options: { row: any; rpc: { data: any; error: any }; order?: any }) {
  const updates: any[] = [];
  const upserts: any[] = [];
  const client: any = {
    from(table: string) {
      if (table === "failed_events") {
        return {
          select: () => makeQuery({ data: [options.row], error: null }),
          update: (patch: any) => ({
            eq: async (_key: string, id: any) => {
              updates.push({ id, ...patch });
              return { error: null };
            },
          }),
        };
      }
      if (table === "webhook_events") {
        return {
          select: () => makeQuery({ data: null, error: null }),
          upsert: async (row: any) => {
            upserts.push(row);
            return { error: null };
          },
        };
      }
      if (table === "payment_orders") {
        return {
          select: () => makeQuery({ data: options.order === undefined ? ORDER_ROW : options.order, error: null }),
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
    rpc: async () => options.rpc,
  };
  return { client, updates, upserts };
}

function webhookRow(payload: Record<string, any>) {
  return {
    id: "fe-1",
    source: "razorpay_webhook",
    event_id: "evt_replay_1",
    payload,
    error: "fulfil_payment_order returned unsuccessful",
    attempts: 1,
    status: "pending",
    first_failed_at: "2026-12-10T09:30:00.000Z",
    last_attempt_at: "2026-12-10T09:30:00.000Z",
    next_retry_at: "2026-12-10T09:32:00.000Z",
  };
}

const CAPTURED_ORDER = {
  event: "order.paid",
  payload: {
    payment: { entity: { order_id: "order_REPLAY1", notes: { user_id: "u-1" } } },
  },
};

function captureFetch() {
  return vi.fn(async () => ({ ok: true, status: 200 }) as unknown as Response);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("replayFailedEvents - payment_completed for a replayed fulfilment", () => {
  it("emits exactly one payment_completed when this replay is what grants the order", async () => {
    const fetchFn = captureFetch();
    vi.stubGlobal("fetch", fetchFn);
    const { client, upserts } = fakeClient({
      row: webhookRow(CAPTURED_ORDER),
      rpc: { data: { success: true }, error: null },
    });

    const summary = await replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

    expect(summary.replayed).toBe(1);
    expect(upserts).toHaveLength(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://us.i.posthog.com/capture/");
    const body = JSON.parse(String(init.body));
    expect(body.event).toBe("payment_completed");
    expect(body.distinct_id).toBe("u-1");
    expect(body.properties.$insert_id).toBe("payment_completed:order_REPLAY1");
    expect(body.properties.amount).toBe(499);
    expect(body.properties.currency).toBe("INR");
    expect(body.properties.plan).toBe("pro_monthly");
    expect(body.properties.$set.is_paid).toBe(true);
  });

  // The function answers an order that is already paid with both flags true.
  it.each([false, true])("emits nothing when the order was already granted (success: %s), so a replay never double counts", async (success) => {
    const fetchFn = captureFetch();
    vi.stubGlobal("fetch", fetchFn);
    const { client } = fakeClient({
      row: webhookRow(CAPTURED_ORDER),
      rpc: { data: { success, already_paid: true }, error: null },
    });

    const summary = await replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

    expect(summary.replayed).toBe(1);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("emits nothing when the fulfilment itself failed", async () => {
    const fetchFn = captureFetch();
    vi.stubGlobal("fetch", fetchFn);
    const { client, updates } = fakeClient({
      row: webhookRow(CAPTURED_ORDER),
      rpc: { data: { success: false, error: "ORDER_INVALID_STATE" }, error: null },
    });

    const summary = await replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

    expect(fetchFn).not.toHaveBeenCalled();
    expect(summary.pending).toBe(1);
    expect(updates[0]).toMatchObject({ status: "pending", attempts: 2 });
  });
});

describe("replayFailedEvents - posthog_capture rows", () => {
  const lostRow = {
    id: "fe-2",
    source: "posthog_capture",
    event_id: "payment_completed:order_REPLAY1",
    payload: {
      event: "payment_completed",
      distinct_id: "u-1",
      plan: "pro_monthly",
      kind: "plan",
      mode: "live",
      amount_paise: 49900,
      currency: "INR",
      transaction_key: "order_REPLAY1",
      reason: null,
      person_properties: { is_paid: true, plan: "pro_monthly" },
      error_code: "http_error",
      error_detail: "PostHog rejected the capture with HTTP 500",
    },
    error: "http_error: PostHog rejected the capture with HTTP 500",
    attempts: 1,
    status: "pending",
    first_failed_at: "2026-12-10T09:30:00.000Z",
    last_attempt_at: "2026-12-10T09:30:00.000Z",
    next_retry_at: "2026-12-10T09:32:00.000Z",
  };

  it("re-sends the lost event and marks the row replayed", async () => {
    const fetchFn = captureFetch();
    vi.stubGlobal("fetch", fetchFn);
    const { client, updates } = fakeClient({ row: lostRow, rpc: { data: null, error: null } });

    const summary = await replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

    expect(summary.replayed).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.properties.$insert_id).toBe("payment_completed:order_REPLAY1");
    expect(body.properties.amount).toBe(499);
    expect(updates[0]).toMatchObject({ status: "replayed" });
  });

  it("keeps the row pending, and records no second row, when PostHog still refuses", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 503 }) as unknown as Response);
    vi.stubGlobal("fetch", fetchFn);
    const { client, updates } = fakeClient({ row: lostRow, rpc: { data: null, error: null } });

    const summary = await replayFailedEvents({ supabaseClient: client, cfEnv: ENV, force: true });

    expect(summary.pending).toBe(1);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ status: "pending", attempts: 2 });
    expect(String(updates[0].error)).toContain("http_error");
  });
});
