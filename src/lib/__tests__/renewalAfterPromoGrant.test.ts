// The money path this pins: a reader whose Pro came from a promo code (provider 'promo') or a hand grant
// (provider 'manual') and who then pays through Razorpay for a higher plan must get the grant, not a refusal.
// Before 20261218a the renewal function refused any subscription row that was not 'razorpay', so the payment
// was taken and nothing was granted. The migration is loaded here into a real Postgres (PGlite), not mocked.
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION = "20261218a_fulfil_renewal_after_promo_grant.sql";
const USER = "11111111-1111-1111-1111-111111111111";
const MONTHLY = 79900;
const QUARTERLY = 179900;

let db: PGlite;

const SCHEMA = `
  create table public.plans (code text primary key, duration_days int, price_paise int, is_active boolean default true);
  create table public.blocked_users (user_id uuid primary key);
  create table public.payment_orders (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    provider text not null default 'razorpay',
    provider_order_id text unique,
    plan_code text,
    addon_code text,
    amount_paise int not null,
    currency text not null default 'INR',
    status text not null default 'created',
    mode text not null default 'live',
    promo_code_id uuid,
    metadata jsonb not null default '{}'::jsonb,
    paid_at timestamptz,
    created_at timestamptz not null default now()
  );
  create table public.subscriptions (
    id uuid primary key default gen_random_uuid(),
    user_id uuid unique not null,
    subscription_id text,
    plan_id text,
    provider text,
    currency text default 'INR',
    amount int,
    status text default 'active',
    current_period_start timestamptz,
    current_period_end timestamptz,
    grace_period_end timestamptz,
    cancel_at_period_end boolean default false,
    metadata jsonb default '{}'::jsonb,
    created_at timestamptz default now(),
    updated_at timestamptz default now()
  );
  create table public.user_addon_credits (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    pack_code text,
    sets_total int,
    sets_remaining int,
    expires_at timestamptz,
    order_id uuid unique,
    created_at timestamptz default now()
  );
  insert into public.plans (code, duration_days, price_paise, is_active) values
    ('monthly', 30, ${MONTHLY}, true), ('quarterly', 90, ${QUARTERLY}, true), ('weekly', 7, 49900, true);
`;

async function fulfil(subId: string, paymentId: string, amount: number) {
  const r = await db.query<{ fulfil_subscription_renewal: any }>(
    `select public.fulfil_subscription_renewal($1, $2, 'live', $3, null) as fulfil_subscription_renewal`,
    [subId, paymentId, amount],
  );
  return r.rows[0].fulfil_subscription_renewal as any;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  const sql = fs.readFileSync(path.resolve(process.cwd(), "supabase/migrations", MIGRATION), "utf8");
  await db.exec(sql);
});

beforeEach(async () => {
  await db.exec(`delete from public.subscriptions; delete from public.payment_orders; delete from public.blocked_users;`);
});

async function seedGrant(provider: "promo" | "manual") {
  await db.query(
    `insert into public.subscriptions (user_id, subscription_id, plan_id, provider, status, currency, amount,
       current_period_start, current_period_end, metadata)
     values ($1, null, 'monthly', $2, 'active', 'INR', 0, now() - interval '5 days', now() + interval '25 days', '{}'::jsonb)`,
    [USER, provider],
  );
}

async function seedRazorpayOrder(subId: string, planCode: string, amount: number, status = "created") {
  await db.query(
    `insert into public.payment_orders (user_id, provider, provider_order_id, plan_code, amount_paise, currency, status, mode)
     values ($1, 'razorpay', $2, $3, $4, 'INR', $5, 'live')`,
    [USER, subId, planCode, amount, status],
  );
}

describe("a paid renewal after a non-Razorpay grant", () => {
  it("grants the paid plan when the existing Pro came from a promo code", async () => {
    await seedGrant("promo");
    await seedRazorpayOrder("sub_paid_1", "quarterly", QUARTERLY);

    const res = await fulfil("sub_paid_1", "pay_1", QUARTERLY);
    expect(res.success).toBe(true);
    expect(res.is_pro).toBe(true);

    const sub = (await db.query<any>(`select plan_id, provider, subscription_id, amount from public.subscriptions where user_id=$1`, [USER])).rows[0];
    expect(sub.provider).toBe("razorpay");
    expect(sub.plan_id).toBe("quarterly");
    expect(sub.subscription_id).toBe("sub_paid_1");
    expect(sub.amount).toBe(QUARTERLY);

    const order = (await db.query<any>(`select status, paid_at from public.payment_orders where provider_order_id='sub_paid_1'`)).rows[0];
    expect(order.status).toBe("paid");
    expect(order.paid_at).not.toBeNull();
  });

  it("does the same when the existing Pro came from a hand grant", async () => {
    await seedGrant("manual");
    await seedRazorpayOrder("sub_paid_2", "quarterly", QUARTERLY);
    const res = await fulfil("sub_paid_2", "pay_2", QUARTERLY);
    expect(res.success).toBe(true);
    const sub = (await db.query<any>(`select provider, plan_id from public.subscriptions where user_id=$1`, [USER])).rows[0];
    expect(sub.provider).toBe("razorpay");
    expect(sub.plan_id).toBe("quarterly");
  });

  it("still refuses to fulfil a promo order through the renewal path", async () => {
    // The reverse direction: a promo order must never become a paid renewal. The order-side provider check is
    // unchanged, so this stays INVALID_PROVIDER.
    await db.query(
      `insert into public.subscriptions (user_id, plan_id, provider, status, current_period_end)
       values ($1, 'monthly', 'promo', 'active', now() + interval '25 days')`, [USER]);
    await db.query(
      `insert into public.payment_orders (user_id, provider, provider_order_id, plan_code, amount_paise, status, mode)
       values ($1, 'promo', 'promo_p1_x', 'monthly', 0, 'created', 'live')`, [USER]);
    const res = await fulfil("promo_p1_x", "pay_x", 0);
    expect(res.success).toBe(false);
    expect(res.code).toBe("INVALID_PROVIDER");
    const sub = (await db.query<any>(`select provider from public.subscriptions where user_id=$1`, [USER])).rows[0];
    expect(sub.provider).toBe("promo");
  });

  it("leaves an already-processed payment unchanged", async () => {
    await seedGrant("promo");
    await seedRazorpayOrder("sub_paid_3", "quarterly", QUARTERLY);
    const first = await fulfil("sub_paid_3", "pay_3", QUARTERLY);
    expect(first.success).toBe(true);
    const endAfterFirst = (await db.query<any>(`select current_period_end from public.subscriptions where user_id=$1`, [USER])).rows[0].current_period_end;

    const second = await fulfil("sub_paid_3", "pay_3", QUARTERLY);
    expect(second.already_processed).toBe(true);
    const endAfterSecond = (await db.query<any>(`select current_period_end from public.subscriptions where user_id=$1`, [USER])).rows[0].current_period_end;
    expect(new Date(endAfterSecond).toISOString()).toBe(new Date(endAfterFirst).toISOString());
  });

  it("never shortens the period a paid renewal extends", async () => {
    // A weaker grant must not replace a stronger one: the renewal extends from max(current_period_end, now).
    await db.query(
      `insert into public.subscriptions (user_id, plan_id, provider, status, current_period_end)
       values ($1, 'quarterly', 'promo', 'active', now() + interval '80 days')`, [USER]);
    await seedRazorpayOrder("sub_paid_4", "monthly", MONTHLY);
    const res = await fulfil("sub_paid_4", "pay_4", MONTHLY);
    expect(res.success).toBe(true);
    const end = (await db.query<any>(`select current_period_end from public.subscriptions where user_id=$1`, [USER])).rows[0].current_period_end;
    expect(new Date(end).getTime()).toBeGreaterThan(Date.now() + 79 * 24 * 3600 * 1000);
  });
});
