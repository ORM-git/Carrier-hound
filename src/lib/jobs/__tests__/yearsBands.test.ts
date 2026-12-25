/**
 * Experience bands are a question about the years a posting states (24 Dec 2026).
 *
 * Two rules, and both are the reason this file exists:
 * - the row must STATE years before a band can match it. `buildRequiredYearsClause` is null-tolerant on purpose (a
 *   saved years range keeps a job that states nothing), and a band is not that question.
 * - the client and the server must answer a band the same way, so the client's mapping sends the server's own tokens.
 */
import { describe, expect, it } from "vitest";
import { bandsForExperienceValue, parseYearsBands, yearsBandsOrExpression } from "@/lib/jobs/yearsBands";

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
