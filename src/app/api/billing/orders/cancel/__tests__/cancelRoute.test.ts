// Live, 20 Dec 2026: /pricing told a reader "Do not pay again while we check this one" above three enabled Buy
// buttons and offered no way to retire the order. This route is that way, and the three properties it must have are
// pinned here: it only touches the caller's own `created` row, it writes `expired` (the table's CHECK allows
// created/paid/failed/expired; `cancelled` is rejected by the database), and it never reports whose order a miss was.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  updates: [] as any[],
  rows: [] as any[],
  updateError: null as any,
  lookupError: null as any,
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
          maybeSingle: async () => state.lookupError ? { data: null, error: state.lookupError } : ({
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
  state.lookupError = null;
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

  // A subscription checkout's row carries a mandate at Razorpay, and the mandate is what can be charged. Closing the row
  // alone left it payable (30 Dec 2026). Cancelling it blind is the other half of the same mistake: a mandate that was
  // paid while our webhook failed has a `created` row too, and a cancel ends what the reader paid for.
  describe("a subscription checkout", () => {
    const ROW = "00000000-0000-4000-8000-0000000000ab";
    const LIVE = { NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_fake", RAZORPAY_KEY_SECRET: "secret-fake" };
    /** The mandate as Razorpay holds it, and what the cancel call does to it. */
    let mandate: any;
    let onCancel: () => boolean;
    let env: Record<string, string>;

    beforeEach(() => {
      state.rows = [{ id: ROW, user_id: "u-reader", status: "created", provider_order_id: "sub_live_1", mode: "live" }];
      mandate = { id: "sub_live_1", status: "created", paid_count: 0 };
      onCancel = () => { mandate.status = "cancelled"; return true; };
      env = { ...LIVE };
    });

    // The gateway is always injected: without it the route falls back to the real `fetch`.
    const cancel = async () => {
      const req = request({ orderId: ROW });
      (req as any).__testDeps = {
        cfEnv: env,
        fetchFn: async (url: any, init: any) => {
          state.fetches.push({ url: String(url), method: init?.method });
          const ok = init?.method === "POST" ? onCancel() : mandate !== null;
          return new Response(JSON.stringify(ok ? mandate : { error: {} }), { status: ok ? 200 : 502 });
        },
      };
      const res = await POST(req);
      return { status: res.status, body: await res.json() };
    };
    const cancelCalls = () => state.fetches.filter((f) => f.method === "POST").length;

    it("open and never charged: the mandate ends at Razorpay, then our row is closed", async () => {
      expect(await cancel()).toEqual({ status: 200, body: { cancelled: true } });
      expect(state.fetches.find((f) => f.method === "POST")?.url).toMatch(/\/subscriptions\/sub_live_1\/cancel$/);
      expect(mandate.status).toBe("cancelled");
      expect(state.updates[0].values.status).toBe("expired");
    });

    it.each([["authenticated", 0], ["active", 1], ["cancelled", 1]])(
      "%s with %i charges: nothing is cancelled and the row stays, because it is what the payment is granted from",
      async (status, paid_count) => {
        mandate = { id: "sub_live_1", status, paid_count };
        const res = await cancel();
        expect([res.status, res.body.code]).toEqual([409, "ALREADY_AUTHORISED"]);
        expect(cancelCalls()).toBe(0);
        expect(state.updates).toHaveLength(0);
      }
    );

    it("paid while the cancel is on its way: the row stays", async () => {
      onCancel = () => { mandate = { id: "sub_live_1", status: "cancelled", paid_count: 1 }; return true; };
      expect((await cancel()).status).toBe(409);
      expect(state.updates).toHaveLength(0);
    });

    it("already ended and never charged: the row is closed with no second cancel", async () => {
      mandate.status = "expired";
      expect((await cancel()).status).toBe(200);
      expect(cancelCalls()).toBe(0);
    });

    it.each([
      ["Razorpay refuses the cancel", () => { onCancel = () => false; }],
      ["Razorpay does not answer", () => { mandate = null; }],
      ["there is no secret", () => { env.RAZORPAY_KEY_SECRET = ""; }],
      ["the key is of the other mode", () => { env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fake"; }],
    ])("%s: 503 and the row stays open", async (_label, arrange) => {
      arrange();
      const res = await cancel();
      expect([res.status, res.body.code]).toEqual([503, "MANDATE_NOT_CONFIRMED"]);
      expect(state.updates).toHaveLength(0);
      expect(mandate?.status ?? "created").toBe("created");
    });

    it("a second press on a closed row does not end a subscription that was paid for", async () => {
      state.rows[0].status = "expired";
      mandate = { id: "sub_live_1", status: "active", paid_count: 1 };
      const res = await cancel();
      expect([res.status, res.body.code]).toEqual([404, "NOTHING_TO_CANCEL"]);
      expect(state.fetches).toEqual([]);
      expect(state.updates).toHaveLength(0);
    });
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

  // 30 Dec 2026 (row 280): every database error on this path answered 503 and logged one sentence, so a 503 seen live
  // had no name. An id the database cannot read as a uuid was one way to get there, and it is not a failure at all.
  it("a real database failure is a 503 for the reader, and the log carries the database's own code", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
    // The row exists and is `created` (30 Dec 2026): the route reads before it closes, so a cell about the WRITE failing
    // has to give it something to write. Without this the read finds nothing, the answer is 404 and the log cell never
    // reaches the branch it is about.
    state.rows = [{ id: "00000000-0000-4000-8000-0000000000cd", user_id: "u-reader", status: "created", provider_order_id: "order_rzp_9" }];
    state.updateError = { code: "PGRST204", message: "Could not find the column", details: "payment_orders", hint: "reload" };
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    spy.mockRestore();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("ORDER_UPDATE_FAILED");
    expect(JSON.stringify(body)).not.toContain("PGRST204"); // the reader's answer names no database code
    const line = lines.join("\n");
    expect(line).toContain("order cancel: update failed");
    expect(line).not.toContain("order cancel: lookup failed");
    expect(line).toContain("PGRST204");
    expect(line).toContain("provider-id");
  });

  it("a failed read has its own code, and nothing is written", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
    state.lookupError = { code: "57014", message: "canceling statement due to statement timeout" };
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    spy.mockRestore();
    expect([res.status, (await res.json()).code]).toEqual([503, "ORDER_LOOKUP_FAILED"]);
    expect(lines.join("\n")).toContain("order cancel: lookup failed");
    expect(state.updates).toHaveLength(0);
  });

  it("a server with no database key has its own code", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
    vi.stubEnv("SUPABASE_SERVICE_KEY", undefined);
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    vi.unstubAllEnvs();
    expect([res.status, (await res.json()).code]).toEqual([503, "NOT_CONFIGURED"]);
  });
});
