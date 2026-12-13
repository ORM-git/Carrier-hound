import { describe, expect, it } from "vitest";
import {
  COUNTRY_EQUALITY_FLAG,
  COUNTRY_EQUALITY_SAFE_CODES,
  SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES,
  SAVED_COUNTRY_REMOTE_CLAUSES,
  countryEqualityApplies,
  countryEqualityOnly,
  countryFilter,
  explicitCountryConstraint,
  getCountryFilterClause,
  savedCountriesOrClause,
  savedCountriesSplitArms,
} from "@/lib/countries";

const REMOTE_ANYWHERE = "XX";

const REMOTE =
  "remote.eq.true,remote_scope.eq.worldwide,remote_eligibility.eq.worldwide,location.ilike.%remote%,location.ilike.%worldwide%";
const REMOTE_BOOLEAN = "remote.eq.true,remote_scope.eq.worldwide,remote_eligibility.eq.worldwide";

describe("countryFilter", () => {
  it("keeps today's OR clause when the rule is off", () => {
    const f = countryFilter("IN", false);
    expect(f).toEqual({ kind: "or", expr: getCountryFilterClause("IN") });
    if (f.kind === "or") expect(f.expr).toContain("location.ilike.%India%");
  });

  it("with the rule on: the picked country, or no country at all, and no location text", () => {
    expect(countryFilter("IN", true)).toEqual({ kind: "or", expr: `country_code.in.(IN,${REMOTE_ANYWHERE})` });
    expect(countryFilter("in", true)).toEqual({ kind: "or", expr: `country_code.in.(IN,${REMOTE_ANYWHERE})` });
    expect(countryFilter("  ae  ", true)).toEqual({ kind: "or", expr: `country_code.in.(AE,${REMOTE_ANYWHERE})` });
    const on = countryFilter("IN", true);
    if (on.kind === "or") {
      expect(on.expr).not.toContain("ilike");
      expect(on.expr).toContain("XX");
    }
  });

  it("a code with no display name builds no clause, rule on or off", () => {
    expect(countryFilter("ZZ", true)).toEqual({ kind: "eq", code: "ZZ" });
    expect(countryFilter("ZZ", false)).toEqual({ kind: "eq", code: "ZZ" });
  });

  it("an empty code never builds a clause, rule on or off", () => {
    expect(countryFilter("", true)).toEqual({ kind: "eq", code: "" });
    expect(countryFilter("   ", false)).toEqual({ kind: "eq", code: "" });
  });

  it("does not depend on the flag name drifting", () => {
    expect(COUNTRY_EQUALITY_FLAG).toBe("CM_COUNTRY_EQUALITY_ONLY");
  });

  it("the remote-anywhere half is the XX sentinel inside the in-list, not a null check", () => {
    expect(REMOTE_ANYWHERE).toBe("XX");
    expect(savedCountriesOrClause(["IN"], true)?.startsWith("country_code.in.(IN,XX)")).toBe(true);
  });
});

describe("savedCountriesOrClause (recommended, saved countries)", () => {
  it("pins the exact generated or() string with the rule on: the in-list, no country, and the boolean remote half", () => {
    expect(savedCountriesOrClause(["IN", "AE"], true)).toBe(
      `country_code.in.(IN,AE,${REMOTE_ANYWHERE}),${REMOTE_BOOLEAN}`
    );
  });

  it("with the rule on it carries no location ILIKE at all", () => {
    const clause = savedCountriesOrClause(["IN"], true) ?? "";
    expect(clause).not.toContain("ilike");
    expect(clause).toContain("XX");
  });

  it("pins the rule-off string: one clause per country, then the same remote half as today", () => {
    expect(savedCountriesOrClause(["IN", "GB"], false)).toBe(
      `${getCountryFilterClause("IN")},${getCountryFilterClause("GB")},${REMOTE}`
    );
  });

  it("a single saved country is still one in-list, not a bare equality", () => {
    expect(savedCountriesOrClause(["IN"], true)).toBe(
      `country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_BOOLEAN}`
    );
  });

  it("returns null when there is nothing to restrict", () => {
    expect(savedCountriesOrClause([], true)).toBeNull();
    expect(savedCountriesOrClause([], false)).toBeNull();
  });

  it("the rule-off remote half is exactly the five clauses, in order, and the rule-on half is the three booleans", () => {
    expect([...SAVED_COUNTRY_REMOTE_CLAUSES]).toEqual(REMOTE.split(","));
    expect([...SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES]).toEqual(REMOTE_BOOLEAN.split(","));
  });
});

describe("explicitCountryConstraint (recommended, picked country)", () => {
  it("multi-code pick with the rule on: in-list plus no country", () => {
    expect(explicitCountryConstraint(["IN", "AE"], "India", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(IN,AE,${REMOTE_ANYWHERE})`,
    });
  });

  it("single-code pick with the rule on is the same shape", () => {
    expect(explicitCountryConstraint(["IN"], "India", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(IN,${REMOTE_ANYWHERE})`,
    });
  });

  it("rule off is the historical OR over every code", () => {
    expect(explicitCountryConstraint(["IN", "GB"], "India", false)).toEqual({
      kind: "or",
      expr: `${getCountryFilterClause("IN")},${getCountryFilterClause("GB")}`,
    });
  });

  it("a full country name that resolves to no code falls through to equality on the raw text", () => {
    expect(explicitCountryConstraint([], "INDIA", false)).toEqual({ kind: "eq", code: "INDIA" });
    expect(explicitCountryConstraint([], "INDIA", true)).toEqual({ kind: "eq", code: "INDIA" });
  });
});

describe("countryEqualityOnly", () => {
  it("is strict: only the exact string true turns it on", () => {
    expect(countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: "true" })).toBe(true);
    for (const v of ["TRUE", "True", "1", "yes", "on", "", "false"]) {
      expect(countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: v })).toBe(false);
    }
  });

  it("is off when the variable is unset", () => {
    expect(countryEqualityOnly({})).toBe(false);
  });
});

/**
 * The measured-safe set: the country rule only reaches equality where the location-text branch was measured
 * to add almost nothing. Everything else keeps today's clause, so the flag cannot take a country past a miss
 * share nobody measured.
 */
describe("COUNTRY_EQUALITY_SAFE_CODES", () => {
  it("names exactly the three countries measured lowest, in order", () => {
    expect([...COUNTRY_EQUALITY_SAFE_CODES]).toEqual(["US", "IN", "AE"]);
  });

  it("with the rule on, every safe country is the equality in-list and no location text", () => {
    for (const code of COUNTRY_EQUALITY_SAFE_CODES) {
      const f = countryFilter(code, true);
      expect(f).toEqual({ kind: "or", expr: `country_code.in.(${code},${REMOTE_ANYWHERE})` });
      if (f.kind === "or") expect(f.expr).not.toContain("ilike");
      expect(countryFilter(code.toLowerCase(), true)).toEqual(f);
    }
  });

  it("with the rule on, a country outside the set keeps today's clause byte for byte", () => {
    for (const code of ["GB", "AU", "DE", "CA", "SG", "MX", "GE"]) {
      expect(countryFilter(code, true)).toEqual({ kind: "or", expr: getCountryFilterClause(code) });
    }
  });

  it("with the rule off, nothing changes for any country", () => {
    for (const code of [...COUNTRY_EQUALITY_SAFE_CODES, "GB", "AU"]) {
      expect(countryFilter(code, false)).toEqual({ kind: "or", expr: getCountryFilterClause(code) });
    }
  });

  it("the predicate needs the flag on, a non-empty list, and every code safe", () => {
    expect(countryEqualityApplies(["US"], true)).toBe(true);
    expect(countryEqualityApplies(["US", "IN", "AE"], true)).toBe(true);
    expect(countryEqualityApplies(["US", "GB"], true)).toBe(false);
    expect(countryEqualityApplies(["US"], false)).toBe(false);
    expect(countryEqualityApplies([], true)).toBe(false);
    expect(countryEqualityApplies([" us "], true)).toBe(true);
  });

  it("a saved list is equality only when every saved country is safe, and only then splits into arms", () => {
    expect(savedCountriesOrClause(["US", "IN"], true)).toBe(
      `country_code.in.(US,IN,${REMOTE_ANYWHERE}),${REMOTE_BOOLEAN}`
    );
    expect(savedCountriesOrClause(["US", "GB"], true)).toBe(
      `${getCountryFilterClause("US")},${getCountryFilterClause("GB")},${REMOTE}`
    );
    expect(savedCountriesSplitArms(["US", "IN"], true)).not.toBeNull();
    expect(savedCountriesSplitArms(["US", "GB"], true)).toBeNull();
    expect(savedCountriesSplitArms(["US"], false)).toBeNull();
  });

  it("an explicit pick follows the same rule", () => {
    expect(explicitCountryConstraint(["US", "AE"], "United States", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(US,AE,${REMOTE_ANYWHERE})`,
    });
    expect(explicitCountryConstraint(["GB"], "United Kingdom", true)).toEqual({
      kind: "or",
      expr: getCountryFilterClause("GB"),
    });
  });
});
