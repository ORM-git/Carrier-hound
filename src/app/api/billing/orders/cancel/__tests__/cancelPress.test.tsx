// @vitest-environment jsdom
// Row 280: "Cancel this order" answered 503 on every press, because the write named `updated_at` and payment_orders has
// no such column. The route's own cells passed: their fake table accepts any column. So this file presses the real
// button against the real route and a real Postgres built from the migrations: columns, status CHECK and triggers.
import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const h = vi.hoisted(() => ({ db: null as any }));

/** The part of supabase-js these callers use, as SQL. A database refusal comes back as `error`, the way PostgREST does. */
const client = vi.hoisted(() => () => ({
  auth: {
    getUser: async () => ({ data: { user: { id: "00000000-0000-4000-8000-0000000000a1" } }, error: null }),
    getSession: async () => ({ data: { session: { access_token: "tok" } } }),
  },
  from: (table: string) => {
    let set: Record<string, unknown> | null = null;
    let cols = "*";
    let tail = "";
    const where: Array<[string, unknown]> = [];
    const run = async () => {
      const args: unknown[] = [];
      const arg = (v: unknown) => "$" + args.push(v);
      const values = set ? Object.entries(set).map(([k, v]) => k + " = " + arg(v)).join(", ") : "";
      const filter = where.map(([c, v]) => (v === null ? c + " is null" : c + " = " + arg(v))).join(" and ");
      const sql = set
        ? `update public.${table} set ${values} where ${filter} returning ${cols}`
        : `select ${cols} from public.${table} where ${filter}${tail}`;
      try {
        return { data: (await h.db.query(sql, args)).rows, error: null };
      } catch (error: any) {
        return { data: null, error: { message: error.message, code: error.code } };
      }
    };
    const q: any = {
      select: (c: string) => ((cols = c), q),
      update: (v: Record<string, unknown>) => ((set = v), q),
      eq: (c: string, v: unknown) => (where.push([c, v]), q),
      is: (c: string) => (where.push([c, null]), q),
      order: (c: string) => ((tail += ` order by ${c} desc`), q),
      limit: (n: number) => ((tail += ` limit ${n}`), q),
      maybeSingle: async () => {
        const res: any = await run();
        return { ...res, data: res.data?.[0] ?? null };
      },
      then: (ok: any, no: any) => run().then(ok, no),
    };
    return q;
  },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: client }));
vi.mock("@/lib/supabase/client", () => ({ createClient: client }));

import UnconfirmedOrdersNotice from "@/components/billing/UnconfirmedOrdersNotice";
import { reopenExpiredOrderForCapture } from "@/lib/billing/expiredOrderRecovery";
import { POST } from "../route";

const migration = (name: string) => fs.readFileSync(path.join(process.cwd(), "supabase/migrations", name), "utf8");
const order = async (providerOrderId: string, status = "created", userId = READER): Promise<string> => {
  const { rows } = await h.db.query(
    "insert into public.payment_orders (user_id, provider_order_id, plan_code, amount_paise, status) values ($1, $2, 'monthly', 149900, $3) returning id",
    [userId, providerOrderId, status],
  );
  return rows[0].id;
};
const statusOf = async (id: string) => (await h.db.query("select status from public.payment_orders where id = $1", [id])).rows[0].status;

beforeAll(async () => {
  h.db = new PGlite();
  await h.db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    create table public.subscriptions (id uuid, user_id uuid); create table public.user_preferences (id uuid, user_id uuid);
    insert into auth.users values ('${READER}'), ('${OTHER}');`);
  await h.db.exec(migration("20261103_plans_addons_usage.sql"));
  await h.db.exec("alter table public.payment_orders add column mode text not null default 'live'"); // 20261104b
  await h.db.exec(migration("20261106c_change_history_triggers.sql"));
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_live_fixture",
  });
}, 60000);
afterAll(() => h.db.close());

describe("row 280: a press on Cancel this order", () => {
  let root: Root;
  const answers: number[] = [];
  beforeEach(() => {
    vi.stubGlobal("fetch", async (url: string, init: any) => {
      const res = await POST(new Request(`https://careermonke.com${url}`, init));
      answers.push(res.status);
      return res;
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("cancels the created order: the route answers 200, the row is expired, and the notice is gone", async () => {
    const id = await order("order_rzp_press");
    const box = document.body.appendChild(document.createElement("div"));
    root = createRoot(box);
    await act(async () => root.render(createElement(UnconfirmedOrdersNotice, { userId: READER })));
    const button = await vi.waitFor(() => {
      const found = [...box.querySelectorAll("button")].find((b) => b.textContent === "Cancel this order");
      if (!found) throw new Error("the notice has not drawn its button yet");
      return found;
    });
    await act(async () => button.click());
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    expect(answers).toEqual([200]);
    expect(await statusOf(id)).toBe("expired");
    await act(async () => { await vi.waitFor(() => expect(box.textContent).toBe("")); });
    act(() => root.unmount());
    // The table keeps no time of its own for this change, so the history trigger is what records it.
    const { rows } = await h.db.query("select changed_columns, changed_at from public.row_change_history where operation = 'UPDATE' and row_id = $1", [id]);
    expect(rows).toEqual([{ changed_columns: ["status"], changed_at: expect.any(Date) }]);
  }, 30000);

  it("closes the order by the provider's id too, and moves no other order", async () => {
    const mine = await order("order_rzp_1");
    const paid = await order("order_rzp_2", "paid");
    const theirs = await order("order_rzp_3", "created", OTHER);
    const press = async (providerOrderId: string) =>
      (await POST(new Request("https://careermonke.com/api/billing/orders/cancel", {
        method: "POST", headers: { Authorization: "Bearer tok" }, body: JSON.stringify({ providerOrderId }),
      }))).status;
    expect([await press("order_rzp_1"), await press("order_rzp_2"), await press("order_rzp_3"), await press("order_rzp_1")]).toEqual([200, 404, 404, 404]);
    expect([await statusOf(mine), await statusOf(paid), await statusOf(theirs)]).toEqual(["expired", "paid", "created"]);
  }, 30000);

  // The same missing column was in the write that saves a reader who cancels and is then charged anyway.
  it("an order that was cancelled and then paid opens again, so the payment can still be granted", async () => {
    const id = await order("order_rzp_late", "expired");
    const capture = { orderId: id, providerOrderId: "order_rzp_late", userId: READER, capturedAmountPaise: 149900, capturedCurrency: "INR" };
    expect(await reopenExpiredOrderForCapture(client(), capture)).toEqual({ reopened: true, reason: "REOPENED" });
    expect(await statusOf(id)).toBe("created");
  });
});
