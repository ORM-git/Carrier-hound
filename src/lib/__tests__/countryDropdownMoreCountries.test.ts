/**
 * Row 13 follow-up (owner ask 3 Dec): the dropdown gains the 31 countries that have live jobs but were not
 * offered. Live counts: jobs_public active rows grouped by country_code, 3 Dec 2026 08:55 IST (35,889 rows).
 */
import { describe, expect, it } from "vitest";
import {
  COUNTRY_CODE_TO_NAME,
  SUPPORTED_COUNTRIES,
  getCountryFilterClause,
  matchCountryWithStrictFallback,
} from "@/lib/countries";

const ADDED: Array<[string, number]> = [
  ["KR", 124],
  ["CN", 103],
  ["VN", 66],
  ["RS", 65],
  ["CO", 62],
  ["TW", 50],
  ["TH", 39],
  ["MY", 38],
  ["CL", 36],
  ["ID", 24],
  ["CR", 22],
  ["SA", 18],
  ["AR", 17],
  ["TR", 9],
  ["EG", 7],
  ["ZA", 7],
  ["NA", 5],
  ["GE", 4],
  ["PE", 4],
  ["UA", 4],
  ["LK", 3],
  ["PK", 3],
  ["UY", 3],
  ["PA", 2],
  ["IS", 1],
  ["KE", 1],
  ["MA", 1],
  ["MU", 1],
  ["NP", 1],
  ["PR", 1],
  ["UZ", 1],
];

describe("country dropdown: 31 more live-job countries", () => {
  const codes = SUPPORTED_COUNTRIES.map((c) => c.code);

  it("appends the 31 countries after the first 43 choices, sorted by live job count then code", () => {
    expect(codes.slice(43)).toEqual(ADDED.map(([c]) => c));
    expect(codes.length).toBe(74);
    const counts = ADDED.map(([, n]) => n);
    expect(counts.every((n, i) => n > 0 && (i === 0 || n <= counts[i - 1]))).toBe(true);
  });

  it("every added entry is in the dictionary with a matching name and label", () => {
    for (const c of SUPPORTED_COUNTRIES.slice(43)) {
      expect(COUNTRY_CODE_TO_NAME[c.code], c.code).toBe(c.name);
      expect(c.label).toBe(`${c.name} (${c.code})`);
    }
  });

  it("has no duplicate codes", () => {
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("Georgia the country does not match Georgia the US state", () => {
    expect(matchCountryWithStrictFallback(null, "Atlanta, Georgia, USA", "GE")).toBe(false);
    expect(matchCountryWithStrictFallback(null, "Georgia, United States", "GE")).toBe(false);
    expect(matchCountryWithStrictFallback(null, "Tbilisi, Georgia", "GE")).toBe(true);
    expect(matchCountryWithStrictFallback("GE", "Remote", "GE")).toBe(true);
    expect(getCountryFilterClause("GE")).toContain("location.not.ilike.%USA%");
  });

  it("a new code filters by country_code and name", () => {
    expect(getCountryFilterClause("KR")).toBe("country_code.eq.KR,location.ilike.%South Korea%");
    expect(matchCountryWithStrictFallback("KR", "Seoul", "KR")).toBe(true);
    expect(matchCountryWithStrictFallback("JP", "Tokyo", "KR")).toBe(false);
  });
});
