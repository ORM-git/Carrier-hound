/**
 * Owner 2 Dec: the country dropdown gains the 28 countries that have live jobs and are already in
 * COUNTRY_CODE_TO_NAME, sorted by live job count. No dictionary change in this PR.
 * Live counts: row 13 matrix (docs/country-coverage-matrix.md in #1039), from the owner's read-only export of
 * active visible jobs grouped by country_code, 2 Dec 2026. Ties keep the order the owner approved (NO, NZ; SK, MT).
 */
import { describe, expect, it } from "vitest";
import { COUNTRY_CODE_TO_NAME, SUPPORTED_COUNTRIES } from "@/lib/countries";

const ORIGINAL = ["", "US", "GB", "CA", "IN", "DE", "FR", "NL", "AU", "ES", "BR", "SG", "IE", "JP", "MX"];
const LIVE_JOBS: Array<[string, number]> = [
  ["PL", 178], ["IL", 138], ["SE", 130], ["IT", 128], ["CH", 102], ["PT", 100], ["FI", 98], ["PH", 80], ["HU", 71], ["AE", 67],
  ["BE", 61], ["RO", 55], ["BG", 53], ["DK", 52], ["AT", 43], ["EE", 37], ["GR", 32], ["CY", 29], ["CZ", 27], ["LU", 22],
  ["LT", 16], ["NO", 14], ["NZ", 14], ["LV", 12], ["HR", 11], ["SI", 5], ["SK", 4], ["MT", 4],
];

describe("country dropdown additions", () => {
  const codes = SUPPORTED_COUNTRIES.map((c) => c.code);

  it("keeps the original 15 choices first and unchanged", () => {
    expect(codes.slice(0, ORIGINAL.length)).toEqual(ORIGINAL);
  });

  it("appends the 28 live-job countries right after the original 15, sorted by live job count", () => {
    expect(codes.slice(ORIGINAL.length, ORIGINAL.length + LIVE_JOBS.length)).toEqual(LIVE_JOBS.map(([c]) => c));
    const counts = LIVE_JOBS.map(([, n]) => n);
    expect(counts.every((n, i) => n > 0 && (i === 0 || n <= counts[i - 1]))).toBe(true);
  });

  it("every added entry is already in the dictionary, with matching name and label", () => {
    for (const c of SUPPORTED_COUNTRIES.slice(ORIGINAL.length)) {
      expect(COUNTRY_CODE_TO_NAME[c.code], c.code).toBe(c.name);
      expect(c.label).toBe(`${c.name} (${c.code})`);
    }
  });

  it("has no duplicate codes", () => {
    expect(new Set(codes).size).toBe(codes.length);
  });
});
