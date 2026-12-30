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
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => (state.user ? { data: { user: state.user }, error: null } : { data: { user: null }, error: { message: "bad token" } }),
    },
    from: (table: string) => ({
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
    // The 404 is the answer; the property is that nothing moved. The fixture answers a filterless update with no rows,
    // so this cell passed whether or not the route scoped the write: the status alone cannot tell "refused" from
    // "expired it and then reported the miss". The update the route issued is the evidence - one write, scoped to
    // `created`, the only status this route may move (route.ts:77).
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].status, "the write is scoped to created rows, so a paid row cannot match it").toBe("created");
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
  it.each(["order-1", "undefined", "order_rzp_9"])("a row id that is not a uuid (%s) closes nothing and asks the database nothing", async (id) => {
    state.updateError = { code: "22P02", message: "invalid input syntax for type uuid" };
    const res = await POST(request({ orderId: id }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("NOTHING_TO_CANCEL");
    expect(state.updates).toHaveLength(0);
  });

  it("a real database failure is a 503 for the reader, and the log carries the database's own code", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
    state.updateError = { code: "PGRST204", message: "Could not find the column", details: "payment_orders", hint: "reload" };
    const res = await POST(request({ providerOrderId: "order_rzp_9" }));
    spy.mockRestore();
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.code).toBe("CANCEL_FAILED");
    expect(JSON.stringify(body)).not.toContain("PGRST204"); // the reader's answer names no database code
    const line = lines.join("\n");
    expect(line).toContain("PGRST204");
    expect(line).toContain("provider-id");
  });
});
