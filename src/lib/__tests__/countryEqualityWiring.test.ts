// Call-site wiring for CM_COUNTRY_EQUALITY_ONLY: the flag-off path must be byte-identical to the old clause at
// every site, and the flag must be read in exactly one place. No Postgres, no PostgREST, no host.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { applySearchFilters, type SearchFilterCtx } from "@/lib/jobs/searchFilters";
import { callLogBuilder } from "@/lib/pagination/readScan";
import { COUNTRY_EQUALITY_FLAG, EXPLICIT_COUNTRY_REMOTE_ARM, getCountryFilterClause } from "@/lib/countries";

const REMOTE_ANYWHERE = "XX";
// The remote arm every pick carries since 29 Dec 2026 (see countries.ts, EXPLICIT_COUNTRY_REMOTE_ARM).
const REMOTE_ARM = EXPLICIT_COUNTRY_REMOTE_ARM;

const ctx = (countryCodeParam: string): SearchFilterCtx => ({
  category: "", remoteOnly: false, countryCodeParam, locationParam: "", jobTypeParam: "", levelParam: "",
  experienceParam: "", workModelParam: "", dateParam: "",
  feedConstraints: { excludedTitles: [], includedCompanies: [], excludedCompanies: [], datePosted: null },
  requiredYears: null, companyParam: "", salaryMinParam: "", sourceTypeParam: "", hasServiceKey: true, cleanQuery: "",
});

const countryCalls = (countryCodeParam: string) => {
  const { q, calls } = callLogBuilder();
  applySearchFilters(q, ctx(countryCodeParam));
  return calls().filter((c) => c.method === "or" || c.method === "eq" || c.method === "in");
};

const SAVED = process.env[COUNTRY_EQUALITY_FLAG];
afterEach(() => {
  if (SAVED === undefined) delete process.env[COUNTRY_EQUALITY_FLAG];
  else process.env[COUNTRY_EQUALITY_FLAG] = SAVED;
});

describe("search recorder (applySearchFilters) keeps today's clause with the flag off", () => {
  it("IN is the historical OR clause, character for character", () => {
    delete process.env[COUNTRY_EQUALITY_FLAG];
    // 29 Dec 2026: the country half is the historical clause character for character; the remote arm is appended to
    // it in every form, because the owner's rule is about the row and not about which shape the pick happens to use.
    expect(countryCalls("IN")).toEqual([{ method: "or", args: [`${getCountryFilterClause("IN")},${REMOTE_ARM}`] }]);
  });

  it("a code with no display name is equality, flag off", () => {
    delete process.env[COUNTRY_EQUALITY_FLAG];
    expect(countryCalls("ZZ")).toEqual([{ method: "eq", args: ["country_code", "ZZ"] }]);
  });

  it("a full country name in the country param is sanitized and uppercased, flag off", () => {
    delete process.env[COUNTRY_EQUALITY_FLAG];
    // "India" is not a 2-letter code: sanitize + uppercase yields "INDIA", which has no clause, so equality.
    expect(countryCalls("India")).toEqual([{ method: "eq", args: ["country_code", "INDIA"] }]);
  });

  it("all / empty never adds a country clause", () => {
    delete process.env[COUNTRY_EQUALITY_FLAG];
    expect(countryCalls("all")).toEqual([]);
    expect(countryCalls("")).toEqual([]);
  });
});

describe("search recorder with the rule on", () => {
  it("IN becomes the picked country or no country, in one clause", () => {
    process.env[COUNTRY_EQUALITY_FLAG] = "true";
    expect(countryCalls("IN")).toEqual([
      { method: "or", args: [`country_code.in.(IN,${REMOTE_ANYWHERE}),${REMOTE_ARM}`] },
    ]);
  });

  it("a code outside the safe set keeps today's clause, not the equality form", () => {
    process.env[COUNTRY_EQUALITY_FLAG] = "true";
    // The rule reaches only the countries measured safe for it. ZZ has no display name, so today's clause for it
    // is plain equality with no null half - and with the rule on it must still be exactly that.
    expect(countryCalls("ZZ")).toEqual([{ method: "eq", args: ["country_code", "ZZ"] }]);
  });

  it("a measured-unsafe country keeps the historical OR clause with the rule on", () => {
    process.env[COUNTRY_EQUALITY_FLAG] = "true";
    // AU measured an 11.40 percent miss rate under equality, so the rule must not reach it.
    expect(countryCalls("AU")).toEqual([{ method: "or", args: [`${getCountryFilterClause("AU")},${REMOTE_ARM}`] }]);
  });

  it("no location ILIKE is applied to the country filter when the rule is on", () => {
    process.env[COUNTRY_EQUALITY_FLAG] = "true";
    for (const c of countryCalls("IN")) {
      expect(JSON.stringify(c.args)).not.toContain("ilike");
    }
  });

  it("anything other than the exact string true stays on the old clause", () => {
    process.env[COUNTRY_EQUALITY_FLAG] = "1";
    expect(countryCalls("IN")).toEqual([{ method: "or", args: [`${getCountryFilterClause("IN")},${REMOTE_ARM}`] }]);
  });
});

describe("one reader for the flag", () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
  const read = (rel: string) => fs.readFileSync(path.resolve(ROOT, rel), "utf8");
  /** Import lines are not usage: an unused import must not satisfy a "goes through the helper" check. */
  const body = (rel: string) => read(rel).replace(/^import[\s\S]*?from\s+"[^"]+";\s*$/gm, "");

  const CALL_SITES = [
    "src/app/api/jobs/search/route.ts",
    "src/app/api/jobs/recommended/route.ts",
    "src/app/api/jobs/pro/route.ts",
    "src/lib/jobs/service.ts",
    "src/lib/jobs/searchFilters.ts",
    "src/lib/api/jobs.ts",
  ];

  it("no call site spells the flag name itself", () => {
    for (const f of CALL_SITES) {
      expect(read(f), f).not.toContain('"CM_COUNTRY_EQUALITY_ONLY"');
      expect(read(f), f).not.toContain("'CM_COUNTRY_EQUALITY_ONLY'");
    }
  });

  it("every call site actually calls countryEqualityOnly, not just imports it", () => {
    for (const f of CALL_SITES) expect(body(f), f).toMatch(/countryEqualityOnly\(/);
  });

  it("every call site actually calls a countries.ts helper, not just imports one", () => {
    for (const f of CALL_SITES) {
      expect(body(f), f).toMatch(/(countryFilter|explicitCountryConstraint|savedCountriesOrClause)\(/);
    }
  });

  it("the flag is declared and read in exactly one module", () => {
    const owner = read("src/lib/countries.ts");
    expect(owner).toContain(`export const COUNTRY_EQUALITY_FLAG = "${COUNTRY_EQUALITY_FLAG}"`);
    expect(owner).toContain("isFlagEnabled(COUNTRY_EQUALITY_FLAG, env)");
  });
});
