/**
 * Experience bands are a question about the years a posting states (24 Dec 2026).
 *
 * Two rules, and both are the reason this file exists:
 * - the row must STATE years before a band can match it. `buildRequiredYearsClause` is null-tolerant on purpose (a
 *   saved years range keeps a job that states nothing), and a band is not that question.
 * - the client and the server must answer a band the same way, so the client's mapping sends the server's own tokens.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { YEARS_BANDS, bandsForExperienceValue, parseYearsBands, splitYearsBands, yearsBandsOrExpression } from "@/lib/jobs/yearsBands";

describe("yearsBandsOrExpression", () => {
  it("requires the row to state years, so a null-year row belongs to no band", () => {
    const expr = yearsBandsOrExpression(["3-5"])!;
    expect(expr).toContain("or(experience_years_min.not.is.null,experience_years_max.not.is.null)");
    expect(expr.startsWith("and(")).toBe(true);
  });

  it("carries one overlap clause per selected band", () => {
    const expr = yearsBandsOrExpression(["3-5", "8+"])!;
    // 3-5: min <= 5 and max >= 3; 8+: min >= 8 only.
    expect(expr).toContain("experience_years_min.lte.5");
    expect(expr).toContain("experience_years_max.gte.3");
    expect(expr).toContain("experience_years_max.gte.8");
    expect(expr.split("and(").length).toBeGreaterThan(1);
  });

  it("is null when nothing is selected", () => {
    expect(yearsBandsOrExpression([])).toBeNull();
    expect(yearsBandsOrExpression(parseYearsBands("junk"))).toBeNull();
  });
});

// Row 398. Postgres uses a partial index only when the query's own conditions prove the index predicate. So every band has
// to ask first for exactly the rows the index holds: a band whose clause drops that test reads the whole country again.
describe("the stated-years index", () => {
  const sql = readFileSync("supabase/migrations/20270102g_jobs_stated_years_feed_idx.sql", "utf8").replace(/--[^\n]*/g, "").replace(/\s+/g, " ");

  it("is partial on the stated-years test that every band opens with", () => {
    expect(sql).toContain("AND (experience_years_min IS NOT NULL OR experience_years_max IS NOT NULL)");
    for (const band of Object.keys(YEARS_BANDS)) {
      expect(yearsBandsOrExpression([band]), band)
        .toMatch(/^and\(or\(experience_years_min\.not\.is\.null,experience_years_max\.not\.is\.null\),/);
    }
  });

  it("keeps the list's own order behind the country, and names no band's number", () => {
    expect(sql).toContain("(country_code, posted_at DESC NULLS LAST, id DESC)");
    expect(sql).not.toMatch(/experience_years_(min|max) *[<>=]/);
  });

  // The index holds only live rows, so the query has to prove that too. A band clause that keeps the stated-years test
  // but loses either of these leaves the index unusable in exactly the same way, and the cell above would stay green.
  it("holds only live rows, and the pool read proves both of those predicates", () => {
    expect(sql).toContain("is_active = true");
    expect(sql).toContain("status = 'active'");
    const route = readFileSync("src/app/api/jobs/recommended/route.ts", "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(route, "the pool read no longer pins status, so the partial index cannot be used").toContain('.eq("status", "active")');
    expect(route, "the pool read no longer pins is_active, so the partial index cannot be used").toContain('.eq("is_active", true)');
  });
});

describe("splitYearsBands", () => {
  it("returns the accepted bands and the rejected tokens, each in the order they came (row 393)", () => {
    expect(splitYearsBands("0-1, 0-2,8+,20+,0-1,0-2,")).toEqual({ accepted: ["0-1", "8+"], rejected: ["0-2", "20+"] });
    // An object's own machinery is not a band, and nothing sent is nothing rejected.
    expect(splitYearsBands("constructor").rejected).toEqual(["constructor"]);
    expect(splitYearsBands(null)).toEqual({ accepted: [], rejected: [] });
  });
});

describe("bandsForExperienceValue", () => {
  it("maps the four control values to the server's tokens", () => {
    expect(bandsForExperienceValue("1-3 Years")).toEqual(["1-3"]);
    expect(bandsForExperienceValue("3-5 Years")).toEqual(["3-5"]);
    expect(bandsForExperienceValue("5+ Years")).toEqual(["5-8", "8+"]);
    expect(bandsForExperienceValue("8+ Years")).toEqual(["8+"]);
  });

  it("sends nothing for All Experience or an unknown value", () => {
    for (const v of ["All Experience", "all", "", null, undefined, "whatever"]) expect(bandsForExperienceValue(v)).toEqual([]);
  });
});

describe("the recommended route applies the same predicate behind the same flag", () => {
  it("names the flag and the expression in its own source", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync("src/app/api/jobs/recommended/route.ts", "utf8"));
    expect(src).toContain("experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))");
    expect(src).toContain("yearsBandsOrExpression(parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)))");
  });
});
