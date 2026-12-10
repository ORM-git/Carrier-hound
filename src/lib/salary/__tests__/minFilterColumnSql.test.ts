import { describe, it, expect } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { salaryMinOrExpression, salaryMinColumnThreshold } from "../minFilter";
import { STATIC_FX_RATES } from "../fx";
import { ANNUALIZATION_FACTORS } from "../normalize";

// Runs the NOT APPLIED migration in a real Postgres (PGlite) and checks the single range predicate returns the same job ids as
// the or(), including thresholds that are not whole cents (a target in INR or GBP divided by its rate).
function toSql(expr: string) {
  return (expr.match(/and\([^)]*\)/g) as string[]).map((b) => {
    const [c, p, m] = b.slice(4, -1).split(",");
    const cs = c === "currency.is.null" ? "currency IS NULL" : `currency = '${c.replace("currency.eq.", "")}'`;
    const ps = p === "salary_period.is.null" ? "salary_period IS NULL" : `salary_period = '${p.replace("salary_period.eq.", "")}'`;
    return `(${cs} AND ${ps} AND salary_min >= ${m.replace("salary_min.gte.", "")})`;
  }).join(" OR ");
}

describe("salary_min_usd_yearly migration, run in Postgres", () => {
  it("matches the or() on the same rows", async () => {
    const db = new PGlite();
    await db.exec("create table public.jobs(id serial, status text default 'active', salary_min numeric, currency text, salary_period text)");
    await db.exec(readFileSync(join(__dirname, "../../../../supabase/migrations/20261211a_jobs_salary_min_usd_yearly.sql"), "utf8"));
    const Ts = [1, 1000, 25000, 40000, 50000, 60000, 75000, 99999, 120000, 150000, 200000, 300000, 20000 / 84, 1234567 / 84, 77777 / 0.79, 4000 / 0.92, 90000 / 1.38];
    const curs: (string | null)[] = [...Object.keys(STATIC_FX_RATES), null, "JPY", "usd"];
    const pers: (string | null)[] = ["yearly", "monthly", "hourly", null, "weekly"];
    const vals: string[] = [];
    for (const T of Ts) for (const cur of curs) for (const per of pers) {
      const rate = STATIC_FX_RATES[cur ?? "USD"] ?? 1;
      const f = ANNUALIZATION_FACTORS[(per ?? "yearly") as "yearly" | "monthly" | "hourly"]?.factor ?? 1;
      const centre = Math.round(((T * rate) / f) * 100);
      for (let d = -5; d <= 5; d++) if (centre + d >= 0) vals.push(`(${(centre + d) / 100},${cur ? `'${cur}'` : "NULL"},${per ? `'${per}'` : "NULL"})`);
    }
    for (let i = 0; i < vals.length; i += 2000) await db.exec("insert into public.jobs(salary_min,currency,salary_period) values " + vals.slice(i, i + 2000).join(","));
    const diffs: string[] = [];
    for (const T of Ts) {
      const o = (await db.query(`select id from public.jobs where salary_min is not null and (${toSql(salaryMinOrExpression(T))}) order by id`)).rows.map((r: any) => r.id).join(",");
      const n = (await db.query(`select id from public.jobs where salary_min is not null and salary_min_usd_yearly >= ${salaryMinColumnThreshold(T)} order by id`)).rows.map((r: any) => r.id).join(",");
      if (o !== n) diffs.push(`T=${T}`);
    }
    expect(vals.length).toBeGreaterThan(8000);
    expect(diffs).toEqual([]);
    // unknown currency, unknown period and null salary have a null column
    const nulls = (await db.query("select count(*)::int as n from public.jobs where salary_min is not null and (currency in ('JPY','usd') or salary_period = 'weekly') and salary_min_usd_yearly is not null")).rows[0] as any;
    expect(nulls.n).toBe(0);
  }, 60000);
});
