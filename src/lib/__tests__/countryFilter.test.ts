import { describe, expect, it } from "vitest";
import {
  COUNTRY_EQUALITY_FLAG,
  COUNTRY_EQUALITY_SAFE_CODES,
  SAVED_COUNTRY_REMOTE_BOOLEAN_CLAUSES,
  SAVED_COUNTRY_REMOTE_CLAUSES,
  countryEqualityApplies,
  countryEqualityOnly,
  countryFilter,
  EXPLICIT_COUNTRY_REMOTE_ARM,
  explicitCountryConstraint,
  explicitCountryExclusion,
  getCountryFilterClause,
  savedCountriesOrClause,
  savedCountriesSplitArms,
} from "@/lib/countries";

const REMOTE_ANYWHERE = "XX";
// Main, 29 Dec 2026, on the owner's 9 Dec rule: a remote job matches every country search, whether it names no
// country (XX) or states its employer's one. The pick's clause carries this arm in both forms, and every pin below
// moved with it - the arm is a decision, not drift.
const REMOTE_ARM = EXPLICIT_COUNTRY_REMOTE_ARM;

const REMOTE =
  "remote.eq.true,remote_scope.eq.worldwide,remote_eligibility.eq.worldwide,location.ilike.%remote%,location.ilike.%worldwide%";
const REMOTE_BOOLEAN = "remote.eq.true,remote_scope.eq.worldwide,remote_eligibility.eq.worldwide";

describe("countryFilter", () => {
  it("keeps today's OR clause when the rule is off", () => {
    const f = countryFilter("IN", false);
    expect(f).toEqual({ kind: "or", expr: `${getCountryFilterClause("IN")},${REMOTE_ARM}` });
    if (f.kind === "or") expect(f.expr).toContain("location.ilike.%India%");
  });

  it("with the rule on: the picked country, or no country at all, or a remote row that states a country", () => {
    expect(countryFilter("IN", true)).toEqual({ kind: "or", expr: `country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_ARM}` });
    expect(countryFilter("in", true)).toEqual({ kind: "or", expr: `country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_ARM}` });
    expect(countryFilter("  ae  ", true)).toEqual({ kind: "or", expr: `country_code.in.(AE,${REMOTE_ANYWHERE}),${REMOTE_ARM}` });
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
      expr: `country_code.in.(IN,AE,${REMOTE_ANYWHERE}),${REMOTE_ARM}`,
    });
  });

  it("single-code pick with the rule on is the same shape", () => {
    expect(explicitCountryConstraint(["IN"], "India", true)).toEqual({
      kind: "or",
      expr: `country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_ARM}`,
    });
  });

  it("rule off is the historical OR over every code", () => {
    expect(explicitCountryConstraint(["IN", "GB"], "India", false)).toEqual({
      kind: "or",
      expr: `${getCountryFilterClause("IN")},${getCountryFilterClause("GB")},${REMOTE_ARM}`,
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
      expect(f).toEqual({ kind: "or", expr: `country_code.in.(${code},${REMOTE_ANYWHERE}),${REMOTE_ARM}` });
      if (f.kind === "or") expect(f.expr).not.toContain("ilike");
      expect(countryFilter(code.toLowerCase(), true)).toEqual(f);
    }
  });

  it("with the rule on, a country outside the set keeps the historical country clause and gains the same remote arm", () => {
    // The location-text half is unchanged, byte for byte. The remote arm is appended to it too: the owner's rule is
    // about the ROW, not about which clause shape the picked country happens to use, so a GB search admits a remote
    // row that states the US for the same reason an IN search does.
    for (const code of ["GB", "AU", "DE", "CA", "SG", "MX", "GE"]) {
      expect(countryFilter(code, true)).toEqual({ kind: "or", expr: `${getCountryFilterClause(code)},${REMOTE_ARM}` });
    }
  });

  it("with the rule off, the country half is unchanged for every country and only the remote arm is new", () => {
    // This pin used to read "nothing changes for any country". The flag decides the country half - equality in-list
    // when it applies, location text when it does not - and that half is still byte for byte. What changed for every
    // country, flag or no flag, is the remote arm (29 Dec decision), which is why the expectation is the historical
    // clause plus the arm rather than the historical clause alone.
    for (const code of [...COUNTRY_EQUALITY_SAFE_CODES, "GB", "AU"]) {
      expect(countryFilter(code, false)).toEqual({ kind: "or", expr: `${getCountryFilterClause(code)},${REMOTE_ARM}` });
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
      expr: `country_code.in.(US,AE,${REMOTE_ANYWHERE}),${REMOTE_ARM}`,
    });
    expect(explicitCountryConstraint(["GB"], "United Kingdom", true)).toEqual({
      kind: "or",
      expr: `${getCountryFilterClause("GB")},${REMOTE_ARM}`,
    });
  });
});

/**
 * The remote arm (29 Dec 2026). The owner's 9 Dec rule is about ABSENCE: a remote job that names no country is
 * remote anywhere and shows in every country search. The sentinel codes and a NULL country_code are both that
 * absence, and both were being dropped by the pick's clause - the sentinel codes only because they are in the
 * in-list, the nulls not at all - while the JS eligibility authority admitted them. A remote row that asserts a
 * real country is a different shape and stays out until the owner says otherwise.
 */
describe("the remote arm of a country pick", () => {
  /** The three shapes this card turns on, evaluated against the clause the route actually sends. */
  const splitTop = (expr: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of expr) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        parts.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    if (cur) parts.push(cur);
    return parts;
  };
  const rowMatches = (row: Record<string, any>, clause: string): boolean => {
    const c = clause.trim();
    const list = splitTop(c);
    if (list.length > 1) return list.some((part) => rowMatches(row, part));
    if (c.startsWith("and(")) return splitTop(c.slice(4, -1)).every((part) => rowMatches(row, part));
    if (c.startsWith("or(")) return splitTop(c.slice(3, -1)).some((part) => rowMatches(row, part));
    const inList = /^([a-z0-9_]+)\.in\.\((.*)\)$/i.exec(c);
    if (inList) return inList[2].split(",").map((v) => v.trim()).includes(String(row[inList[1]] ?? ""));
    const m = /^([a-z0-9_]+)\.(eq|is)\.(.*)$/i.exec(c);
    if (!m) throw new Error(`cannot evaluate clause: ${c}`);
    if (m[2].toLowerCase() === "eq") return String(row[m[1]] ?? "") === m[3];
    return m[3] === "null" ? row[m[1]] === null || row[m[1]] === undefined : String(row[m[1]]) === m[3];
  };
  const indiaClause = () => {
    const picked = explicitCountryConstraint(["IN"], "India", true);
    return picked.kind === "or" ? picked.expr : "";
  };

  it("pins the exact clause: the country half, then the arm for a remote row that names no country", () => {
    expect(indiaClause()).toBe(
      `country_code.in.(IN,${REMOTE_ANYWHERE}),and(remote.eq.true,or(country_code.is.null,country_code.in.(XX,UNKNOWN,ALL,WW)))`
    );
    expect(indiaClause()).toBe(`country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_ARM}`);
  });

  it("admits a remote row with no country at all - the case the authority already allowed and the clause dropped", () => {
    // The defect: isJobEligible's step 3 admits a remote row with no known country, but the pick's clause matched
    // only the sentinel CODES, so a bare "Remote" row stored with a NULL country_code never reached the authority.
    expect(rowMatches({ country_code: null, remote: true }, indiaClause())).toBe(true);
    expect(rowMatches({ country_code: "UNKNOWN", remote: true }, indiaClause())).toBe(true);
    expect(rowMatches({ country_code: "XX", remote: true }, indiaClause())).toBe(true);
  });

  it("keeps a remote row that asserts a real foreign country OUT, which is the boundary of the rule", () => {
    // A remote row that says DE is a Germany row on its face. The sentinel rule is about rows that name no country,
    // and widening this needs the owner's sign-off and a measurement, not an inference from the sentinel.
    expect(rowMatches({ country_code: "DE", remote: true }, indiaClause())).toBe(false);
    expect(rowMatches({ country_code: "US", remote: true }, indiaClause())).toBe(false);
  });

  it("admits nothing extra on site: the arm is remote-only", () => {
    expect(rowMatches({ country_code: null, remote: false }, indiaClause())).toBe(false);
    expect(rowMatches({ country_code: "DE", remote: false }, indiaClause())).toBe(false);
    expect(rowMatches({ country_code: "IN", remote: false }, indiaClause())).toBe(true);
  });

  it("the complement negates the country half only, never the arm", () => {
    // The other-countries rung ANDs this onto a read that already requires remote. If the arm were negated here, the
    // rung would ask for `remote = true AND NOT remote = true` and serve nothing - the trap
    // savedCountriesCountryExclusion documents for the saved-countries clause.
    // No NULL arm here (30 Dec 2026): the strict clause this complements carries the remote arm, which already serves a
    // remote row that names no country, so an arm would serve that row twice rather than rescue it.
    expect(explicitCountryExclusion(["IN"], "India", true)).toBe(`country_code.not.in.(IN,${REMOTE_ANYWHERE})`);
    const historical = explicitCountryExclusion(["GB"], "United Kingdom", true);
    expect(historical).not.toBeNull();
    expect(historical).not.toContain("remote.eq");
  });
});
