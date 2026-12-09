import { describe, expect, it } from "vitest";
import {
  COUNTRY_EQUALITY_FLAG,
  COUNTRY_REMOTE_ANYWHERE_CLAUSE,
  SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES,
  SAVED_COUNTRY_REMOTE_CLAUSES,
  countryEqualityOnly,
  countryFilter,
  explicitCountryConstraint,
  getCountryFilterClause,
  savedCountriesOrClause,
} from "@/lib/countries";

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
    expect(countryFilter("IN", true)).toEqual({ kind: "or", expr: `country_code.eq.IN,${COUNTRY_REMOTE_ANYWHERE_CLAUSE}` });
    expect(countryFilter("in", true)).toEqual({ kind: "or", expr: `country_code.eq.IN,${COUNTRY_REMOTE_ANYWHERE_CLAUSE}` });
    expect(countryFilter("  gb  ", true)).toEqual({ kind: "or", expr: `country_code.eq.GB,${COUNTRY_REMOTE_ANYWHERE_CLAUSE}` });
    const on = countryFilter("IN", true);
    if (on.kind === "or") {
      expect(on.expr).not.toContain("ilike");
      expect(on.expr).toContain("country_code.is.null");
    }
  });

  it("a code with no display name keeps the null half with the rule on", () => {
    expect(countryFilter("ZZ", true)).toEqual({ kind: "or", expr: `country_code.eq.ZZ,${COUNTRY_REMOTE_ANYWHERE_CLAUSE}` });
    expect(countryFilter("ZZ", false)).toEqual({ kind: "eq", code: "ZZ" });
  });

  it("an empty code never builds a clause, rule on or off", () => {
    expect(countryFilter("", true)).toEqual({ kind: "eq", code: "" });
    expect(countryFilter("   ", false)).toEqual({ kind: "eq", code: "" });
  });

  it("does not depend on the flag name drifting", () => {
    expect(COUNTRY_EQUALITY_FLAG).toBe("CM_COUNTRY_EQUALITY_ONLY");
  });

  it("the remote-anywhere clause is the null country check", () => {
    expect(COUNTRY_REMOTE_ANYWHERE_CLAUSE).toBe("country_code.is.null");
  });
});

describe("savedCountriesOrClause (recommended, saved countries)", () => {
  it("pins the exact generated or() string with the rule on: the in-list, no country, and the boolean remote half", () => {
    expect(savedCountriesOrClause(["IN", "GB"], true)).toBe(
      `country_code.in.(IN,GB),${COUNTRY_REMOTE_ANYWHERE_CLAUSE},${REMOTE_BOOLEAN}`
    );
  });

  it("with the rule on it carries no location ILIKE at all", () => {
    const clause = savedCountriesOrClause(["IN"], true) ?? "";
    expect(clause).not.toContain("ilike");
    expect(clause).toContain("country_code.is.null");
  });

  it("pins the rule-off string: one clause per country, then the same remote half as today", () => {
    expect(savedCountriesOrClause(["IN", "GB"], false)).toBe(
      `${getCountryFilterClause("IN")},${getCountryFilterClause("GB")},${REMOTE}`
    );
  });

  it("a single saved country is still one in-list, not a bare equality", () => {
    expect(savedCountriesOrClause(["IN"], true)).toBe(
      `country_code.in.(IN),${COUNTRY_REMOTE_ANYWHERE_CLAUSE},${REMOTE_BOOLEAN}`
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
    expect(explicitCountryConstraint(["IN", "GB"], "India", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(IN,GB),${COUNTRY_REMOTE_ANYWHERE_CLAUSE}`,
    });
  });

  it("single-code pick with the rule on is the same shape", () => {
    expect(explicitCountryConstraint(["IN"], "India", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(IN),${COUNTRY_REMOTE_ANYWHERE_CLAUSE}`,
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
