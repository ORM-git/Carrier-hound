import { describe, expect, it } from "vitest";
import {
  COUNTRY_EQUALITY_FLAG,
  SAVED_COUNTRY_REMOTE_CLAUSES,
  countryEqualityOnly,
  countryFilter,
  explicitCountryConstraint,
  getCountryFilterClause,
  savedCountriesOrClause,
} from "@/lib/countries";

const REMOTE =
  "remote.eq.true,remote_scope.eq.worldwide,remote_eligibility.eq.worldwide,location.ilike.%remote%,location.ilike.%worldwide%";

describe("countryFilter", () => {
  it("keeps today's OR clause when the flag is off", () => {
    const f = countryFilter("IN", false);
    expect(f).toEqual({ kind: "or", expr: getCountryFilterClause("IN") });
    if (f.kind === "or") expect(f.expr).toContain("location.ilike.%India%");
  });

  it("uses plain equality when the flag is on, which is what the composite index serves", () => {
    expect(countryFilter("IN", true)).toEqual({ kind: "eq", code: "IN" });
    expect(countryFilter("in", true)).toEqual({ kind: "eq", code: "IN" });
    expect(countryFilter("  gb  ", true)).toEqual({ kind: "eq", code: "GB" });
  });

  it("falls back to equality for a code with no display name, flag on or off", () => {
    expect(countryFilter("ZZ", false)).toEqual({ kind: "eq", code: "ZZ" });
    expect(countryFilter("ZZ", true)).toEqual({ kind: "eq", code: "ZZ" });
  });

  it("an empty code is equality with an empty value, which every caller guards before it gets here", () => {
    expect(countryFilter("", true)).toEqual({ kind: "eq", code: "" });
    expect(countryFilter("   ", false)).toEqual({ kind: "eq", code: "" });
  });

  it("does not depend on the flag name drifting", () => {
    expect(COUNTRY_EQUALITY_FLAG).toBe("CM_COUNTRY_EQUALITY_ONLY");
  });
});

describe("savedCountriesOrClause (recommended, saved countries)", () => {
  it("pins the exact generated or() string with the flag on", () => {
    expect(savedCountriesOrClause(["IN", "GB"], true)).toBe(`country_code.in.(IN,GB),${REMOTE}`);
  });

  it("pins the flag-off string: one clause per country, then the same remote half", () => {
    expect(savedCountriesOrClause(["IN", "GB"], false)).toBe(
      `${getCountryFilterClause("IN")},${getCountryFilterClause("GB")},${REMOTE}`
    );
  });

  it("a single saved country is still one in-list, not a bare equality", () => {
    expect(savedCountriesOrClause(["IN"], true)).toBe(`country_code.in.(IN),${REMOTE}`);
  });

  it("returns null when there is nothing to restrict", () => {
    expect(savedCountriesOrClause([], true)).toBeNull();
    expect(savedCountriesOrClause([], false)).toBeNull();
  });

  it("the remote half is exactly the five clauses, in order", () => {
    expect([...SAVED_COUNTRY_REMOTE_CLAUSES]).toEqual(REMOTE.split(","));
  });
});

describe("explicitCountryConstraint (recommended, picked country)", () => {
  it("multi-code pick is an in-list with the flag on", () => {
    expect(explicitCountryConstraint(["IN", "GB"], "India", true)).toEqual({ kind: "in", codes: ["IN", "GB"] });
  });

  it("single-code pick is still an in-list with the flag on", () => {
    expect(explicitCountryConstraint(["IN"], "India", true)).toEqual({ kind: "in", codes: ["IN"] });
  });

  it("flag off is the historical OR over every code", () => {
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
