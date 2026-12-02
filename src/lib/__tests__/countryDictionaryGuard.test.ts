/**
 * Owner 2 Dec: missing country names added to COUNTRY_CODE_TO_NAME, with an eligibility guard so that only full
 * country names count, 2-letter codes and US state words are never read as a country, and a US state context stays
 * US. Ambiguous names (Georgia, Panama, Peru, Turkey) are left out of the dictionary.
 * Live counts: row 13 matrix (owner read-only export, 2 Dec).
 */
import { describe, expect, it } from "vitest";
import { COUNTRY_CODE_TO_NAME, getCountryName, getCountryFilterClause } from "@/lib/countries";
import { hasUsStateContext, isJobEligible, normalizeUserCountries } from "@/lib/jobs/eligibility";

const ADDED: Array<[string, string, number]> = [
  ["KR", "South Korea", 120], ["VN", "Vietnam", 63], ["RS", "Serbia", 60], ["CO", "Colombia", 58], ["CN", "China", 53],
  ["TW", "Taiwan", 42], ["TH", "Thailand", 41], ["CL", "Chile", 34], ["MY", "Malaysia", 32], ["ID", "Indonesia", 21],
  ["CR", "Costa Rica", 19], ["SA", "Saudi Arabia", 11], ["AR", "Argentina", 10], ["NA", "Namibia", 5], ["ZA", "South Africa", 5],
  ["UA", "Ukraine", 4], ["LK", "Sri Lanka", 3], ["PK", "Pakistan", 3], ["UY", "Uruguay", 2], ["EG", "Egypt", 2],
  ["IS", "Iceland", 1], ["KE", "Kenya", 1], ["UZ", "Uzbekistan", 1], ["MA", "Morocco", 1], ["MU", "Mauritius", 1],
];
const SKIPPED_AMBIGUOUS = ["GE", "PA", "PE", "TR"];
const remoteJob = (location: string, country_code: string | null = null) =>
  ({ remote: true, country_code, location, remote_scope: null, remote_eligibility: null });

describe("dictionary additions", () => {
  it.each(ADDED)("%s -> %s (live jobs %i)", (code, name, live) => {
    expect(live).toBeGreaterThan(0);
    expect(COUNTRY_CODE_TO_NAME[code]).toBe(name);
    expect(getCountryName(code.toLowerCase())).toBe(name);
    expect(normalizeUserCountries([name]).codes).toEqual([code]);
    expect(getCountryFilterClause(code)).toBe(`country_code.eq.${code},location.ilike.%${name}%`);
  });

  it("leaves the ambiguous names out", () => {
    for (const code of SKIPPED_AMBIGUOUS) expect(COUNTRY_CODE_TO_NAME[code], code).toBeUndefined();
  });
});

describe("eligibility guard: US state context stays US", () => {
  it.each([
    "Boston, MA", "Atlanta, Georgia", "Denver, CO", "Pittsburgh, PA", "Boise, ID", "Little Rock, AR", "San Jose, CA",
    "Mexico, MO", "Paris, Texas", "Remote - Boston, MA",
  ])("US user keeps the remote US job at %s", (location) => {
    expect(isJobEligible(remoteJob(location), ["US"], { filterEnabled: true })).toBe(true);
  });

  it("detects state context only from a ', XX' abbreviation or a full state name", () => {
    expect(hasUsStateContext("Boston, MA")).toBe(true);
    expect(hasUsStateContext("Atlanta, Georgia")).toBe(true);
    expect(hasUsStateContext("Casablanca, Morocco")).toBe(false);
    expect(hasUsStateContext("Remote, or hybrid")).toBe(false); // lowercase words are not abbreviations
    expect(hasUsStateContext("")).toBe(false);
  });
});

describe("eligibility guard: only full country names count", () => {
  it.each(["Bogotá, Colombia", "Seoul, South Korea", "Casablanca, Morocco", "Berlin, Germany", "Mexico City, Mexico"])(
    "US user: remote job naming a foreign country (%s) is excluded",
    (location) => expect(isJobEligible(remoteJob(location), ["US"], { filterEnabled: true })).toBe(false),
  );

  it("a bare 2-letter code is never read as a country", () => {
    expect(isJobEligible(remoteJob("Berlin, DE"), ["US"], { filterEnabled: true })).toBe(true);
  });

  it("a user who saved a new country gets its jobs", () => {
    expect(isJobEligible(remoteJob("Seoul, South Korea"), ["KR"], { filterEnabled: true })).toBe(true);
    expect(isJobEligible({ ...remoteJob("Seoul"), remote: false }, ["South Korea"], { filterEnabled: true })).toBe(false);
    expect(isJobEligible({ ...remoteJob("Seoul", "KR"), remote: false }, ["South Korea"], { filterEnabled: true })).toBe(true);
  });

  it("India/Indiana guard still holds", () => {
    expect(isJobEligible(remoteJob("Indianapolis, Indiana"), ["US"], { filterEnabled: true })).toBe(true);
    expect(isJobEligible(remoteJob("Bengaluru, India"), ["US"], { filterEnabled: true })).toBe(false);
  });
});
