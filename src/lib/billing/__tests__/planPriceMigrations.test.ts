// The prices a database built from the repo ends at are the prices the app charges.
//
// 20270102h is the migration that lands them: it writes `SET price_paise = live.price_paise FROM (VALUES ...)`, the one
// form that survives every price file before it. The earlier files still pass through prices production never took -
// 20261205a sets monthly to 79900, and a rebuild reaches 799 before h corrects it - so this does not claim the history
// is clean. It claims the end state cannot drift from PLAN_PRICING: whichever file writes a plan price last, the
// number a rebuilt database holds is the number the app charges, or this goes red.
import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { PLAN_PRICING } from "@/config/plans";

const FINAL_PRICE_MIGRATION = "20270102h_billing_as_live.sql";

/** The plan prices the last price migration writes, read from its VALUES list. */
function finalPlanPrices(): Map<string, number> {
  const sql = readFileSync(path.join("supabase", "migrations", FINAL_PRICE_MIGRATION), "utf8");
  const body = sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
  const statement = body.match(
    /UPDATE\s+public\.plans\s+p\s+SET\s+price_paise\s*=\s*live\.price_paise[\s\S]*?FROM\s*\(VALUES([\s\S]*?)\)\s*AS\s+live/i,
  );
  expect(statement, `${FINAL_PRICE_MIGRATION} writes public.plans from a VALUES list`).not.toBeNull();
  const prices = new Map<string, number>();
  for (const row of statement![1].matchAll(/\(\s*'([a-z_]+)'\s*,\s*(\d+)\s*\)/g)) {
    prices.set(row[1], Number(row[2]));
  }
  return prices;
}

describe("the prices a rebuilt database ends at", () => {
  const prices = finalPlanPrices();

  it("reads the VALUES list, not a SET form it cannot see", () => {
    // A positive control: an empty map would let the two cells below pass over nothing. h writes exactly one row per
    // plan the app sells, and the parse has to find all three.
    expect([...prices.keys()].sort()).toEqual(Object.keys(PLAN_PRICING).sort());
  });

  it("are the prices the app charges, for every plan the app sells", () => {
    for (const [code, plan] of Object.entries(PLAN_PRICING)) {
      expect(prices.get(code), `${FINAL_PRICE_MIGRATION} sets ${code}`).toBe(plan.price_paise);
    }
  });

  it("and no plan the app does not sell", () => {
    for (const code of prices.keys()) {
      expect(Object.keys(PLAN_PRICING), `${FINAL_PRICE_MIGRATION} sets ${code}, which is not in PLAN_PRICING`).toContain(code);
    }
  });
});
