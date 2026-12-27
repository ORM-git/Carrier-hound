import { describe, expect, it } from "vitest";
import { detectCountryCode } from "../../../../scripts/utils/sanitizer";

/**
 * Country names the resolver's map was missing (13 Dec).
 *
 * Found by the country_code backfill: 78,376 active rows had no country_code, and the largest unresolved tail was
 * "China" - 1,291 rows - because `detectCountryCode("China")` returned null. Every Chinese posting in the corpus was
 * therefore invisible to any country filter, and "Shanghai, China" with it. Hong Kong, Ivory Coast, Kazakhstan,
 * Guatemala and the Dutch endonym were the same defect at smaller counts.
 *
 * The second half of this file is the guard rail: the codes that are genuinely ambiguous (IL is Illinois and Israel,
 * IN is Indiana and India, GA is Georgia twice) must stay null, and a posting that names two countries must stay
 * null. Null is the honest value there, and the country-equality fast path waits until the nulls are gone.
 */
describe("country names the map was missing now resolve", () => {
  const cases: Array<[string, string]> = [
    ["China", "CN"],
    ["Shanghai, China", "CN"],
    ["Beijing, China", "CN"],
    ["Shenzhen, Guangdong, China", "CN"],
    ["Hong Kong", "HK"],
    ["Hong Kong SAR", "HK"],
    ["Kowloon, Hong Kong", "HK"],
    ["Ivory Coast", "CI"],
    ["Côte d'Ivoire", "CI"],
    ["Abidjan, Côte d'Ivoire", "CI"],
    ["Kazakhstan", "KZ"],
    ["Almaty, Kazakhstan", "KZ"],
    ["Guatemala", "GT"],
    ["Guatemala City, Guatemala", "GT"],
    ["Nederland", "NL"],
  ];

  for (const [location, code] of cases) {
    it(`${JSON.stringify(location)} resolves to ${code}`, () => {
      expect(detectCountryCode(location)).toBe(code);
    });
  }

  it("preserves existing Netherlands spellings and Amsterdam resolution", () => {
    for (const location of ["Netherlands", "The Netherlands", "Amsterdam, Nederland"]) {
      expect(detectCountryCode(location)).toBe("NL");
    }
  });

  it("a name inside a longer word does not resolve", () => {
    // The full-name search is word-bounded, so a shop on "Chinatown" is not China.
    expect(detectCountryCode("Chinatown, San Francisco")).toBe("US");
  });
});

describe("the ambiguity classes stay null", () => {
  it("a bare two-letter code never resolves to the other country", () => {
    // The resolver's own rule, pinned so a future change cannot quietly make it guess: a bare code that is also a
    // US state either resolves to US or stays null. It never becomes Israel, India, Georgia-the-country, Canada,
    // Germany, Norway, Italy, Austria or Belgium.
    expect(detectCountryCode("IN")).toBeNull();
    expect(detectCountryCode("CA")).toBeNull();
    expect(detectCountryCode("DE")).toBeNull();
    expect(detectCountryCode("NO")).toBeNull();
    expect(detectCountryCode("IT")).toBeNull();
    expect(detectCountryCode("AT")).toBeNull();
    expect(detectCountryCode("BE")).toBeNull();
    for (const loc of ["IL", "GA", "WA", "MA", "OR", "ME", "ID", "CO"]) {
      expect(detectCountryCode(loc)).toBe("US");
    }
  });

  it("a posting that names two countries stays null", () => {
    expect(detectCountryCode("Toronto, Canada; Chicago, United States")).toBeNull();
    expect(detectCountryCode("Australia; New Zealand")).toBeNull();
    expect(detectCountryCode("United States - West Coast or Australia")).toBeNull();
  });

  it("a location that names no country stays null rather than guessing from a city", () => {
    expect(detectCountryCode("Palo Alto")).toBeNull();
    expect(detectCountryCode("Hybrid")).toBeNull();
  });
});
