// Row 283: the other redeem tests answer for the database, so they pass whatever the database would say. Here nothing
// answers for it. The database is built from schema.sql and every migration in the repo (PGlite), and the real route, the
// real code check and the real fulfil_payment_order run against it.
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
import { buildRepoDatabase } from "../../../../../../../scripts/lib/repo-database";
import { POST } from "../route";

const READER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const BILLING = /\b(subscriptions|payment_orders|promo_codes|plans|user_addon_credits)\b/;

let db: PGlite;

/** As much of supabase-js as the route uses, over the real database. */
function client() {
  const from = (table: string) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const bind = (v: unknown) => `$${args.push(v)}`;
    let head = false;
    let sql = "";
    const run = async () => {
      const text = sql + (where.length ? ` where ${where.join(" and ")}` : "");
      try {
        const rows = (await db.query<any>(text.startsWith("select") ? text : `${text} returning *`, args)).rows;
        return head ? { count: rows[0].n as number, data: null, error: null } : { data: rows, error: null };
      } catch (e: any) {
        return { data: null, count: null, error: { code: e.code, message: e.message } };
      }
    };
    const q: any = {
      select: (cols = "*", opts?: { head?: boolean }) => {
        head = Boolean(opts?.head);
        sql ||= `select ${head ? "count(*)::int as n" : cols} from public.${table}`;
        return q;
      },
      insert: (row: Record<string, unknown>) => {
        sql = `insert into public.${table} (${Object.keys(row).join(", ")}) values (${Object.values(row).map(bind).join(", ")})`;
        return q;
      },
      update: (row: Record<string, unknown>) => {
        sql = `update public.${table} set ${Object.entries(row).map(([k, v]) => `${k} = ${bind(v)}`).join(", ")}`;
        return q;
      },
      eq: (col: string, v: unknown) => (where.push(`${col} = ${bind(v)}`), q),
      in: (col: string, v: unknown[]) => (where.push(`${col} = any(${bind(v)})`), q),
      limit: () => q,
      maybeSingle: async () => {
        const r = await run();
        return { ...r, data: r.data?.[0] ?? null };
      },
      then: (ok: any, no: any) => run().then(ok, no),
    };
    return q;
  };
  const rpc = async (fn: string, a: Record<string, unknown>) => {
    try {
      const named = Object.keys(a).map((k, i) => `${k} => $${i + 1}`).join(", ");
      return { data: (await db.query<{ r: unknown }>(`select public.${fn}(${named}) as r`, Object.values(a))).rows[0].r, error: null };
    } catch (e: any) {
      return { data: null, error: { code: e.code, message: e.message } };
    }
  };
  return { from, rpc, auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) } };
}

const redeem = async (code: string, user = READER) => {
  const req = new Request("https://x.test/api/billing/promo/redeem", {
    method: "POST",
    headers: { authorization: `Bearer ${user}` },
    body: JSON.stringify({ code, planCode: "monthly" }),
  });
  (req as any).__testDeps = {
    env: { NEXT_PUBLIC_BILLING_ENABLED: "true" },
    getSupabaseAdmin: client,
    checkRateLimit: async () => ({ allowed: true, source: "db" }),
  };
  const res = await POST(req);
  return { status: res.status, body: (await res.json()) as any };
};
const rows = async (sql: string) => (await db.query<any>(sql)).rows;

beforeAll(async () => {
  db = await buildRepoDatabase(BILLING);
  await db.exec(`insert into auth.users (id) values ('${READER}'), ('${OTHER}')`);
}, 120_000);

afterAll(() => db?.close());

beforeEach(async () => {
  await db.exec(`truncate public.payment_orders, public.subscriptions, public.promo_codes cascade;
    insert into public.promo_codes (code, percent, max_redemptions) values ('FULL-GRANT', 100, 1), ('HALF-PRICE', 50, null);`);
});

describe("redeeming a code against the repo's own SQL", () => {
  it("a 100% code gives Pro for the plan's own number of days, and its order is paid at zero", async () => {
    expect(await redeem("FULL-GRANT")).toEqual({ status: 200, body: { granted: true, plan: "monthly", percent: 100 } });
    expect(await rows(`select user_id, status, (current_period_end::date - now()::date) as days from public.subscriptions`)).toEqual([
      { user_id: READER, status: "active", days: 30 },
    ]);
    expect(await rows(`select provider, status, amount_paise, paid_at is not null as stamped from public.payment_orders`)).toEqual([
      { provider: "promo", status: "paid", amount_paise: 0, stamped: true },
    ]);
  });

  it("the same reader can't use it twice, and the plan doesn't grow", async () => {
    await redeem("FULL-GRANT");
    const before = await rows(`select current_period_end from public.subscriptions`);
    expect(before).toHaveLength(1);
    expect(await redeem("FULL-GRANT")).toMatchObject({ status: 409, body: { code: "PROMO_FIRST_PAYMENT_ONLY" } });
    expect(await rows(`select current_period_end from public.subscriptions`)).toEqual(before);
  });

  it("a code that is used up gives the next reader nothing", async () => {
    await redeem("FULL-GRANT");
    expect(await redeem("FULL-GRANT", OTHER)).toMatchObject({ status: 409, body: { code: "PROMO_EXHAUSTED" } });
    expect(await rows(`select user_id from public.subscriptions`)).toEqual([{ user_id: READER }]);
  });

  it("a discount code is not redeemed here", async () => {
    expect(await redeem("HALF-PRICE")).toMatchObject({ status: 409, body: { code: "PROMO_NOT_FULL" } });
    expect(await rows(`select id from public.payment_orders`)).toEqual([]);
  });

  it("the function is the one production runs, byte for byte", async () => {
    // Read from production on 2 Jan 2027. A new version needs its md5 here, from the database it was applied to.
    expect(await rows(`select md5(prosrc) as md5 from pg_proc where proname = 'fulfil_payment_order'`)).toEqual([
      { md5: "d65f3393fd7a4c36b0f42c447bd3eba5" },
    ]);
  });
});
