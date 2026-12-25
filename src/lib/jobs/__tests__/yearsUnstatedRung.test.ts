// The experience rung's "states no years" arm (25 Dec 2026).
//
// The rung serves the rows the band cannot see - the ones that state no years at all - so they appear below the stated
// matches. It asked with `and(min_experience_years.is.null, max_experience_years.is.null)`, and both of those columns
// are NULL on every active row, so the arm was true for the whole corpus: a rung that claimed to partition "states
// nothing" from "states something" and instead served everything. The second cell is the one that matters - it fails
// on the old clause because the old clause cannot exclude anything.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { matchesPostgrestOr } from "./postgrestLogicTree";

const CLAUSE = "and(experience_years_min.is.null,experience_years_max.is.null)";

describe("the experience rung's unstated-years arm", () => {
  it("serves a row that states no years and excludes one that states any", () => {
    expect(matchesPostgrestOr(CLAUSE, { experience_years_min: null, experience_years_max: null })).toBe(true);
    expect(matchesPostgrestOr(CLAUSE, { experience_years_min: 3, experience_years_max: null })).toBe(false);
    expect(matchesPostgrestOr(CLAUSE, { experience_years_min: null, experience_years_max: 5 })).toBe(false);
  });

  it("the search route asks with that clause, not the empty pair that is true for every row", () => {
    const route = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(route).toContain(CLAUSE);
    expect(route).not.toContain("and(min_experience_years.is.null,max_experience_years.is.null)");
  });
});
