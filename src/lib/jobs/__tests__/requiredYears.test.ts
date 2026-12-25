import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { parseYearsOfExperience, matchesRequiredYears, buildRequiredYearsClause, normalizeRequiredYearsRange, rangeFromSliderHandles, isRequiredYearsRangeActive } from "../requiredYears";
import { matchesPostgrestOr } from "./postgrestLogicTree";

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/required-years-cases.json"), "utf8"));

describe("extractor matches the shared fixture (the Python normalizer reads the same file)", () => {
  for (const c of CASES) {
    it(JSON.stringify(c.text).slice(0, 60), () => {
      const b = parseYearsOfExperience(c.text);
      expect([b?.min_experience_years ?? null, b?.max_experience_years ?? null]).toEqual([c.min_experience_years, c.max_experience_years]);
    });
  }
});

// The row shape production actually carries (25 Dec 2026): the populated pair. min/max_experience_years are NULL on
// every active row, so a fixture built on them proved the clause and the predicate agreed about columns nothing fills.
const J = (min: number | null, max: number | null) => ({ experience_years_min: min, experience_years_max: max });
describe("range selection", () => {
  const sel = { min: 0, max: 2 };
  it("inclusive overlap, unknown kept", () => {
    expect(matchesRequiredYears(J(2, 4), sel)).toBe(true);
    expect(matchesRequiredYears(J(3, null), sel)).toBe(false);
    expect(matchesRequiredYears(J(null, 1), sel)).toBe(true);
    expect(matchesRequiredYears(J(null, null), sel)).toBe(true);
  });
  it("0..top is inactive; upper at top is unbounded without forcing lower to 11", () => {
    expect(isRequiredYearsRangeActive(rangeFromSliderHandles(0, 11))).toBe(false);
    expect(rangeFromSliderHandles(3, 11)).toEqual({ min: 3, max: null });
    expect(rangeFromSliderHandles(11, 11)).toEqual({ min: 11, max: null });
    expect(matchesRequiredYears(J(1, 2), { min: 3, max: null })).toBe(false);
    expect(matchesRequiredYears(J(8, null), { min: 3, max: null })).toBe(true);
  });
  it("rejects non-finite, negative and inverted input", () => {
    expect(normalizeRequiredYearsRange({ min: NaN, max: Infinity })).toEqual({ min: null, max: null });
    expect(normalizeRequiredYearsRange({ min: -1, max: 3 })).toEqual({ min: null, max: 3 });
    expect(normalizeRequiredYearsRange({ min: 5, max: 2 })).toEqual({ min: null, max: null });
    expect(buildRequiredYearsClause({ min: NaN, max: null })).toBeNull();
  });
  it("server clause selects the same jobs as the client predicate", () => {
    const jobs = [J(2, 4), J(3, null), J(null, 1), J(null, null), J(0, 0), J(5, 8), J(null, 6), J(1, null)];
    for (const s of [{ min: 0, max: 2 }, { min: 3, max: null }, { min: 2, max: 5 }, { min: 11, max: null }, { min: null, max: 1 }]) {
      const clause = buildRequiredYearsClause(s)!;
      for (const j of jobs) expect(matchesPostgrestOr(clause, j), JSON.stringify([s, j])).toBe(matchesRequiredYears(j, s));
    }
  });
});

/**
 * The years filter reads the pair that carries data (25 Dec 2026).
 *
 * Over the empty pair the clause was `or(col.is.null,col.lte.N)` on a column that is NULL on every row, which admits
 * everything: the drawer's required-years filter was inert while looking like it worked. These cells pin the column
 * names the clause emits and the fallback that keeps an older payload answering.
 */
describe("the required-years clause and predicate read the populated pair", () => {
  it("the clause names experience_years_min / experience_years_max, never the empty pair", () => {
    const clause = buildRequiredYearsClause({ min: 3, max: null })!;
    expect(clause).toContain("experience_years_max.gte.3");
    expect(clause).not.toContain("min_experience_years");
    expect(clause).not.toContain("max_experience_years.");
  });

  it("a row that states only the populated pair answers, and one that states nothing is kept", () => {
    expect(matchesRequiredYears({ experience_years_min: 5, experience_years_max: 8 }, { min: 3, max: null })).toBe(true);
    expect(matchesRequiredYears({ experience_years_min: 1, experience_years_max: 2 }, { min: 5, max: null })).toBe(false);
    expect(matchesRequiredYears({}, { min: 5, max: null })).toBe(true);
  });

  it("an older payload that still carries the empty pair answers through the fallback", () => {
    expect(matchesRequiredYears({ min_experience_years: 5, max_experience_years: 8 }, { min: 3, max: null })).toBe(true);
  });

  it("when a row carries BOTH pairs with different values, the populated pair wins", () => {
    // The reviewer flipped jobInterval to prefer the old pair and all 67 cells stayed green, because every fixture
    // carries only one pair. This cell pins the precedence: a row whose populated pair says 5-8 and whose old pair says
    // 1-2 passes a 3+ filter, and the mirror image fails it. Swap the preference and one of the two flips.
    const populatedSaysFiveToEight = {
      experience_years_min: 5,
      experience_years_max: 8,
      min_experience_years: 1,
      max_experience_years: 2,
    };
    const populatedSaysOneToTwo = {
      experience_years_min: 1,
      experience_years_max: 2,
      min_experience_years: 5,
      max_experience_years: 8,
    };
    expect(matchesRequiredYears(populatedSaysFiveToEight, { min: 3, max: null })).toBe(true);
    expect(matchesRequiredYears(populatedSaysOneToTwo, { min: 3, max: null })).toBe(false);
  });
});
