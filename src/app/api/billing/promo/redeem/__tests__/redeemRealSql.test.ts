// Row 283: the other promo tests answer for the database, so they pass whatever the database would say. Here nothing
// answers for it. The database is built from schema.sql and every migration in the repo (PGlite), and the real routes, the
// real code check and the real fulfil_payment_order run against it.
//
// Two routes: redeeming a full-grant code (/api/billing/promo/redeem), and the checkout a code or the wheel opens
// (/api/billing/razorpay/order). The second is the path a buyer with a discount walks, and it had only fakes.
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gin } from "@electric-sql/pglite/contrib/btree_gin";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
import { POST } from "../route";
import { POST as ORDER } from "../../../razorpay/order/route";

const SUPABASE = path.resolve(process.cwd(), "supabase");
const READER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
/** What Supabase itself provides before any migration runs. */
const PLATFORM = `
  create role anon; create role authenticated; create role service_role; create role authenticator;
  create schema auth; create schema storage; create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as 'select null::uuid';
  create function auth.role() returns text language sql stable as 'select null::text';
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid, bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz, updated_at timestamptz, metadata jsonb);
  create function storage.foldername(t text) returns text[] language sql as $$ select string_to_array(t, '/') $$;`;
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
    let tail = "";
    const run = async () => {
      const text = sql + (where.length ? ` where ${where.join(" and ")}` : "") + tail;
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
      order: (col: string, opts?: { ascending?: boolean }) => {
        tail = ` order by ${col} ${opts?.ascending === false ? "desc" : "asc"}`;
        return q;
      },
      limit: (n?: number) => {
        tail += ` limit ${n ?? 1}`;
        return q;
      },
      maybeSingle: async () => {
        const r = await run();
        return { ...r, data: r.data?.[0] ?? null };
      },
      single: async () => {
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
  db = new PGlite({ extensions: { btree_gin, pg_trgm } });
  await db.exec(PLATFORM);
  const files = fs.readdirSync(path.join(SUPABASE, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const file of ["schema.sql", ...files.map((f) => `migrations/${f}`)]) {
    const sql = fs.readFileSync(path.join(SUPABASE, file), "utf8");
    try {
      await db.exec(sql);
    } catch (e: any) {
      // pg_cron and CREATE INDEX CONCURRENTLY can't run here. A file that touches billing has to.
      await db.exec("rollback");
      if (BILLING.test(sql.replace(/^\s*--.*$/gm, ""))) throw new Error(`${file}: ${e.message}`);
    }
  }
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

// Row 283, the other half: the code-entry and wheel path a buyer with a discount actually walks is the ORDER route, and
// it was covered only by fakes - a fake database and a fake gateway, so the test passed whatever the SQL said. Here the
// order route runs against the database built from the repo's own schema and migrations, and the payment is fulfilled by
// the function production runs.
//
// What a code does to the amount is the owner's rule of 31 Dec 2026, and it is not a discount: 299 / 499 / 1,079 is the
// floor, a code is the same gate as the wheel, and the amount is the plan price whatever the percent says
// (src/lib/billing/promoCodes.ts). The percent is recorded - on the order's promo_code_id and in the gateway's notes -
// and this cell pins that, because "nobody can reconstruct what a redeemed promo does to an order" was the complaint.
const GATEWAY = "order_test_discount_1";
const MONTHLY = { price_paise: 49900, duration_days: 30, percent: 40 };

/** The order route's Razorpay call, answered locally, and the body it was handed kept for the assertion. */
const gateway = () => {
  const calls: any[] = [];
  const fetchFn = async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: GATEWAY, amount: body.amount, currency: body.currency, status: "created" }),
    };
  };
  return { calls, fetchFn };
};

const order = async (code: string, user = READER, gw = gateway()) => {
  const req = new Request("https://x.test/api/billing/razorpay/order", {
    method: "POST",
    headers: { authorization: `Bearer ${user}` },
    body: JSON.stringify({ planCode: "monthly", promoCode: code }),
  });
  (req as any).__testDeps = {
    env: {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      RAZORPAY_MODE: "live",
      RAZORPAY_KEY_ID: "rzp_live_testkey",
      RAZORPAY_KEY_SECRET: "rzp_test_secret",
    },
    getSupabaseAdmin: client,
    checkRateLimit: async () => ({ allowed: true, source: "db" }),
    verifyUserNotBanned: async () => ({ isBlocked: false }),
    fetchFn: gw.fetchFn,
  };
  const res = await ORDER(req);
  return { status: res.status, body: (await res.json()) as any, asked: gw.calls[0] };
};

describe("a code-entered order, against the repo's own SQL", () => {
  beforeEach(async () => {
    await db.exec(`insert into public.promo_codes (code, percent, max_redemptions) values ('WHEEL-40', 40, null)`);
  });

  it("prices at the plan price and stamps the code and its percent on the order", async () => {
    const r = await order("WHEEL-40");
    expect(r.status).toBe(200);
    // What the gateway was asked for, and what the row records. The percent is carried where the two records can be
    // joined: the row's promo_code_id, and the gateway notes beside the amount it was charged.
    expect(r.asked.amount).toBe(MONTHLY.price_paise);
    expect(r.asked.notes).toMatchObject({ promo_percent: "40", code: "monthly" });
    const [row] = await rows(
      `select o.provider, o.status, o.amount_paise, o.currency, p.code, p.percent
         from public.payment_orders o join public.promo_codes p on p.id = o.promo_code_id`,
    );
    expect(row).toEqual({
      provider: "razorpay",
      status: "created",
      amount_paise: MONTHLY.price_paise,
      currency: "INR",
      code: "WHEEL-40",
      percent: 40,
    });
  });

  it("is first-order-only: a reader who already paid is refused before any order exists", async () => {
    await db.exec(`insert into public.payment_orders (user_id, provider, provider_order_id, amount_paise, currency, status)
                   values ('${READER}', 'razorpay', 'order_paid_before', 49900, 'INR', 'paid')`);
    const r = await order("WHEEL-40");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PROMO_FIRST_PAYMENT_ONLY");
    expect(await rows(`select count(*)::int as n from public.payment_orders where provider_order_id = '${GATEWAY}'`)).toEqual([{ n: 0 }]);
  });

  it("hands back the same unpaid order instead of opening a second one", async () => {
    const first = await order("WHEEL-40");
    expect(first.status).toBe(200);
    const second = await order("WHEEL-40");
    expect(second.status).toBe(200);
    expect(second.body.orderId).toBe(GATEWAY);
    expect(await rows(`select count(*)::int as n from public.payment_orders`)).toEqual([{ n: 1 }]);
  });

  it("a captured payment fulfils the order to the plan's own period", async () => {
    expect((await order("WHEEL-40")).status).toBe(200);
    // A live order, because a test-mode capture is answered with no entitlements by design.
    const [fulfilled] = await rows(`select public.fulfil_payment_order('${GATEWAY}', '${READER}', 'live') as r`);
    expect(fulfilled.r).toMatchObject({ success: true });
    expect(
      await rows(`select status, provider, (current_period_end::date - current_period_start::date) as days from public.subscriptions`),
    ).toEqual([{ status: "active", provider: "razorpay", days: MONTHLY.duration_days }]);
    expect(
      await rows(`select status, amount_paise, paid_at is not null as stamped from public.payment_orders where provider_order_id = '${GATEWAY}'`),
    ).toEqual([{ status: "paid", amount_paise: MONTHLY.price_paise, stamped: true }]);
  });
});
