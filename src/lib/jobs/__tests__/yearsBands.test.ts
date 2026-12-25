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

describe("the chip and the filter answer the same question about the same row", () => {
  // 25 Dec 2026: the filter read `min_experience_years` / `max_experience_years`, which are null on every active row,
  // while the card parsed the body - so the same job could be found by one and drawn by the other with a different
  // answer. Both read `experience_years_min` / `experience_years_max` now, and this cell holds them together.
  const row = { experience_years_min: 5, experience_years_max: 8, description: "You will build things. 5+ years of experience required." };

  it("agrees on a row that states its years", async () => {
    const { matchesPostgrestOr } = await import("./postgrestLogicTree");
    const { experienceFact } = await import("@/lib/jobs/jobFacts");
    const expr = yearsBandsOrExpression(["5-8"])!;
    expect(matchesPostgrestOr(expr, row)).toBe(true);
    expect(experienceFact(row as never)).toBe("5-8 yrs");
    // And a band the row's range does not touch is not served, while the chip still draws the row's own years. "0-1"
    // rather than "8+": the overlap rule is inclusive at both ends, so a 5-8 row does touch 8+.
    expect(matchesPostgrestOr(yearsBandsOrExpression(["0-1"])!, row)).toBe(false);
    expect(experienceFact(row as never)).toBe("5-8 yrs");
  });

  it("agrees on a row that states nothing", async () => {
    const { matchesPostgrestOr } = await import("./postgrestLogicTree");
    const { experienceFact } = await import("@/lib/jobs/jobFacts");
    const unstated = { experience_years_min: null, experience_years_max: null, description: "Registered Nurse" };
    expect(matchesPostgrestOr(yearsBandsOrExpression(["5-8"])!, unstated)).toBe(false);
    expect(experienceFact(unstated as never)).toBeNull();
  });
});
