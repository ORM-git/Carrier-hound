// Live, 20 Dec 2026: /pricing told a reader "Do not pay again while we check this one" above three enabled Buy
// buttons and offered no way to retire the order. This route is that way, and the three properties it must have are
// pinned here: it only touches the caller's own `created` row, it writes `expired` (the table's CHECK allows
// created/paid/failed/expired; `cancelled` is rejected by the database), and it never reports whose order a miss was.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  updates: [] as any[],
  rows: [] as any[],
  updateError: null as any,
  user: { id: "u-reader" } as { id: string } | null,
  /** Every call the route made to Razorpay, in order, so a cell can say what happened before our row moved. */
  fetches: [] as { url: string; method?: string }[],
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => (state.user ? { data: { user: state.user }, error: null } : { data: { user: null }, error: { message: "bad token" } }),
    },
    from: (table: string) => ({
      // The route reads the row before closing it (30 Dec 2026): a subscription checkout's row carries the Razorpay
      // mandate, and the mandate is what can be charged. This read does NOT filter on status - the route decides what a
      // non-`created` row means - so it is a separate matcher from the update's.
      select: (_cols: string) => {
        const filter: any = { table };
        const chain: any = {
          eq: (col: string, val: any) => {
            filter[col] = val;
            return chain;
          },
          maybeSingle: async () => ({
            data:
              state.rows.find(
                (r) =>
                  (filter.id !== undefined ? r.id === filter.id : r.provider_order_id === filter.provider_order_id) &&
                  r.user_id === filter.user_id
              ) ?? null,
            error: null,
          }),
        };
        return chain;
      },
      update: (values: any) => {
        const filter: any = { table, values };
        state.updates.push(filter);
        const chain: any = {
          eq: (col: string, val: any) => {
            filter[col] = val;
            return chain;
          },
          select: async () => {
            if (state.updateError) return { data: null, error: state.updateError };
            const match = state.rows.filter(
              (r) =>
                (filter.id !== undefined ? r.id === filter.id : r.provider_order_id === filter.provider_order_id) &&
                r.user_id === filter.user_id &&
                r.status === filter.status
            );
            return { data: match.map((r) => ({ id: r.id })), error: null };
          },
        };
        return chain;
      },
    }),
  }),
}));

let POST: (req: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
  POST = (await import("@/app/api/billing/orders/cancel/route")).POST as any;
}, 60000);

beforeEach(() => {
  state.updates.length = 0;
  state.rows = [];
  state.updateError = null;
  state.fetches.length = 0;
  state.user = { id: "u-reader" };
});

function request(body: any, bearer = "tok") {
  const req = new Request("https://careermonke.com/api/billing/orders/cancel", {
    method: "POST",
    headers: { Authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  (req as any).__testDeps = { cfEnv: {} };
  return req;
}

describe("cancelling an unconfirmed order", () => {
  it("retires the reader's own created order as expired", async () => {
    state.rows = [{ id: "00000000-0000-4000-8000-000000000001", user_id: "u-reader", status: "created" }];
    const res = await POST(request({ orderId: "00000000-0000-4000-8000-000000000001" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: true });
    expect(state.updates[0].values.status).toBe("expired");
    expect(state.updates[0].user_id).toBe("u-reader");
    expect(state.updates[0].status).toBe("created");
  });

  it("retires the Razorpay mandate before it closes a subscription checkout", async () => {
    // The defect this pins (30 Dec 2026): the row was closed and the mandate left payable, so a reader who cancelled
    // and started again could end up with two mandates that could both be charged.
    process.env.RAZORPAY_KEY_ID = "rzp_test_fake";
    process.env.RAZORPAY_KEY_SECRET = "secret-fake";
    state.rows = [{ id: "00000000-0000-4000-8000-0000000000ab", user_id: "u-reader", status: "created", provider_order_id: "sub_live_1" }];
    const req = request({ orderId: "00000000-0000-4000-8000-0000000000ab" });
    (req as any).__testDeps = {
      cfEnv: {},
      fetchFn: async (url: any, init: any) => {
        state.fetches.push({ url: String(url), method: init?.method });
        return new Response(JSON.stringify({ id: "sub_live_1", status: "cancelled" }), { status: 200 });
      },
    };
    const res = await POST(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: true });
    // The mandate is retired first, and only then is our row closed.
    expect(state.fetches).toHaveLength(1);
    expect(state.fetches[0].url).toContain("/subscriptions/sub_live_1/cancel");
    expect(state.updates[0].values.status).toBe("expired");
  });

  it("a repeat cancel does not open a second mandate", async () => {
    // A second press on an already-closed checkout must not create or authorise anything: the row is not `created`, so
    // nothing moves and the answer is the same one a stranger's id gets.
    //
    // The gateway is injected here for the same reason the cell above injects it, and the reason is not tidiness: this
    // route falls back to the real `fetch` when `__testDeps.fetchFn` is absent, so a cell that omits it makes a LIVE
    // POST to api.razorpay.com with whatever keys happen to be in `process.env`. A test that reaches the internet is
    // worse than no test - it passes for reasons nobody controls.
    process.env.RAZORPAY_KEY_ID = "rzp_test_fake";
    process.env.RAZORPAY_KEY_SECRET = "secret-fake";
    state.rows = [{ id: "00000000-0000-4000-8000-0000000000ab", user_id: "u-reader", status: "expired", provider_order_id: "sub_live_1" }];
    const req = request({ orderId: "00000000-0000-4000-8000-0000000000ab" });
    (req as any).__testDeps = {
      cfEnv: {},
      fetchFn: async (url: any, init: any) => {
        state.fetches.push({ url: String(url), method: init?.method });
        return new Response(JSON.stringify({ id: "sub_live_1", status: "cancelled" }), { status: 200 });
      },
    };
    const res = await POST(req);
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NOTHING_TO_CANCEL");
    expect(state.updates).toHaveLength(0);
    // Exactly one call, and it is the cancel: re-confirming a terminal mandate is idempotent at Razorpay, and "opens
    // nothing" is asserted against a call that was actually made rather than against an empty array, which would have
    // been true by construction.
    expect(state.fetches).toHaveLength(1);
    expect(state.fetches[0].url).toMatch(/\/subscriptions\/sub_live_1\/cancel$/);
  });

  it.each(["order-1", "undefined", "order_rzp_9"])("a row id that is not a uuid (%s) closes nothing and asks the database nothing", async (id) => {
    // #4336's finding, carried here because this branch reads the row before closing it: without the guard the pre-read
    // hands the text to Postgres, 22P02 comes back as a lookup error and the reader gets a blind 503 for an id that
    // could never have matched a row.
    process.env.RAZORPAY_KEY_ID = "rzp_test_fake";
    process.env.RAZORPAY_KEY_SECRET = "secret-fake";
    const res = await POST(request({ orderId: id }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NOTHING_TO_CANCEL");
    expect(state.updates).toHaveLength(0);
    expect(state.fetches).toHaveLength(0);
  });

  it("does not move another reader's order, and does not say whose it is", async () => {
    state.rows = [{ id: "00000000-0000-4000-8000-000000000002", user_id: "someone-else", status: "created" }];
    const res = await POST(request({ orderId: "00000000-0000-4000-8000-000000000002" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    // The canonical error shape: a printable `error` and a machine `code`. The body must not carry the other reader's
    // id, and it must not say whether the row exists at all.
    expect(typeof body.error).toBe("string");
    expect(body.code).toBe("NOTHING_TO_CANCEL");
    expect(JSON.stringify(body)).not.toContain("someone-else");
  });

  it("does not move a paid order", async () => {
    state.rows = [{ id: "00000000-0000-4000-8000-000000000003", user_id: "u-reader", status: "paid" }];
    const res = await POST(request({ orderId: "00000000-0000-4000-8000-000000000003" }));
    expect(res.status).toBe(404);
    // The 404 is the answer; the property is that nothing moved. **The evidence changed with the flow (30 Dec 2026),
    // not to suit the test:** this route used to update first and find out from the write's row count that nothing
    // matched, so "one write, scoped to `created`" was the proof that a paid row could not move. It now reads the row
    // first - it has to, because a subscription checkout's mandate must be retired before our row is closed - so a paid
    // row is refused BEFORE any write is issued. The proof is therefore no write at all, which is the stronger
    // statement: not "the write missed it" but "no write was attempted".
    expect(state.updates).toHaveLength(0);
  });

  it("asks for a session", async () => {
    state.user = null;
    const res = await POST(request({ orderId: "00000000-0000-4000-8000-000000000001" }));
    expect(res.status).toBe(401);
    expect(state.updates).toHaveLength(0);
  });

  it("asks which order", async () => {
    const res = await POST(request({}));
    expect(res.status).toBe(400);
    expect(state.updates).toHaveLength(0);
  });

  // 23 Dec 2026: the checkout client is never given our row id - /api/billing/razorpay/order answers with Razorpay's
  // order id and nothing else - so the abandoned-checkout retirement arrives with the provider's id. The same three
  // properties must hold on that path: only the caller's row, only while it is `created`, and no answer that says
  // whose order a miss was.
  it("retires by the provider order id for the checkout client", async () => {
    state.rows = [{ id: "row-9", provider_order_id: "order_rzp_9", user_id: "u-reader", status: "created" }];
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ cancelled: true });
    expect(state.updates[0].provider_order_id).toBe("order_rzp_9");
    expect(state.updates[0].values.status).toBe("expired");
    expect(state.updates[0].user_id).toBe("u-reader");
    expect(state.updates[0].status).toBe("created");
    // It must not address the row by an id the caller never sent.
    expect(state.updates[0].id).toBeUndefined();
  });

  it("a provider order id belonging to another reader moves nothing", async () => {
    state.rows = [{ id: "row-9", provider_order_id: "order_rzp_9", user_id: "someone-else", status: "created" }];
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.code).toBe("NOTHING_TO_CANCEL");
    expect(JSON.stringify(body)).not.toContain("someone-else");
  });

  it("a paid order cannot be retired by its provider id either", async () => {
    state.rows = [{ id: "row-9", provider_order_id: "order_rzp_9", user_id: "u-reader", status: "paid" }];
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    expect(res.status).toBe(404);
  });
});
