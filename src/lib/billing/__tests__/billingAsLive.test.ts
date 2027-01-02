// Row 284: a database built from the repo has the billing that production runs. Read from production on 2 Jan 2027.
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLAN_PRICING } from "@/config/plans";
import { BILLING, comparisonQuery } from "../../../../scripts/compare-billing-schema";
import { buildRepoDatabase } from "../../../../scripts/lib/repo-database";

let db: PGlite;
const rows = async (sql: string) => (await db.query<any>(sql)).rows;
beforeAll(async () => {
  db = await buildRepoDatabase(BILLING);
}, 120_000);
afterAll(() => db?.close());

describe("billing in a database built from the repo", () => {
  it("sells each plan at the price and length the app shows", async () => {
    const plans = Object.values(PLAN_PRICING).map((p) => ({ code: p.code, price_paise: p.price_paise, duration_days: p.duration_days }));
    expect(await rows(`select code, price_paise, duration_days from public.plans order by code`)).toEqual(
      plans.sort((a, b) => a.code.localeCompare(b.code)),
    );
  });

  it("one reader's open offer order doesn't refuse another reader", async () => {
    const a = "00000000-0000-4000-8000-00000000000a", b = "00000000-0000-4000-8000-00000000000b";
    await db.exec(`insert into auth.users (id) values ('${a}'), ('${b}')`);
    const [{ id }] = await rows(`insert into public.pricing_offers (user_id, plan_code, percent, expires_at) values ('${a}', 'monthly', 40, now() + interval '1 day') returning id`);
    const order = (user: string, n: number) =>
      db.query(`insert into public.payment_orders (user_id, provider, provider_order_id, plan_code, amount_paise, offer_id, mode) values ('${user}', 'razorpay', 'order_${n}', 'monthly', 49900, '${id}', 'live')`);
    await order(a, 1);
    await order(b, 2);
    await expect(order(a, 3)).rejects.toThrow(/payment_orders_one_open_order_per_offer_plan/);
  });

  it("only the service role can spend or return a plan's or add-on's sets", async () => {
    expect(
      await rows(`select p.proname, r.role from pg_proc p cross join (values ('anon'), ('authenticated')) r(role)
        where p.pronamespace = 'public'::regnamespace and p.proname ~ '^(consume_(addon|plan)_set|refund_plan|record_plan)' and has_function_privilege(r.role, p.oid, 'execute')`),
    ).toEqual([]);
  });

  it("has the column that the cancel and clean-up writes set", async () => {
    await expect(db.query(`update public.payment_orders set status = 'expired', updated_at = now() where provider_order_id = 'order_2'`)).resolves.toBeTruthy();
  });
});

describe("the comparison query", () => {
  it("says nothing when the two match, names what changed, and ignores comments and line endings", async () => {
    const query = await comparisonQuery(db);
    const compare = async () => (await rows(query))[0].out;
    expect(await compare()).toEqual({ production_has: null, repo_has: null });

    const [fn] = await rows(`select pg_get_functiondef(oid) as def from pg_proc where proname = 'get_pricing_offer'`);
    await db.exec(fn.def.replace("$function$\n", "$function$\n  -- a note\n\n").replace(/\n/g, "\r\n"));
    expect(await compare()).toEqual({ production_has: null, repo_has: null });

    await db.exec(`update public.plans set price_paise = 1 where code = 'weekly'; alter table public.promo_codes add column extra text`);
    const out = await compare();
    expect(out.repo_has).toEqual(["plan weekly"]);
    expect(out.production_has.map((d: any) => d.item)).toEqual(["column promo_codes.extra", "plan weekly"]);
  });
});
