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

  it("Indian cities and states a board writes without the country resolve to IN (31 Dec 2026)", () => {
    const places = ["Coimbatore", "Nagpur", "Lucknow", "Mysuru", "Visakhapatnam", "Bhubaneswar", "Vadodara", "Nashik", "Karnataka", "Maharashtra", "Tamil Nadu", "Kerala"];
    for (const place of places) {
      expect(detectCountryCode(place), place).toBe("IN");
      expect(detectCountryCode(`${place}, India`), `${place}, India`).toBe("IN");
    }
    expect(detectCountryCode("Pune, Maharashtra")).toBe("IN");
    // Shared names still say nothing on their own, and a stated second country still wins the doubt.
    for (const shared of ["Salem", "Punjab", "Surat", "Hyderabad, Pakistan"]) expect(detectCountryCode(shared), shared).toBeNull();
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

/**
 * A missing location is not a worldwide-remote one (29 Dec 2026).
 *
 * `'unspecified'` sat in REMOTE_ANYWHERE_LOCATIONS, so a board that gave no location at all resolved to the sentinel
 * code - the same value a board that said "Remote / Worldwide / EMEA" gets. The sentinel is a real code: it passes
 * every guard and matches every country filter, so a row whose board said nothing was treated as worldwide-remote.
 * Measured on the live API with eligibility off: 33 of 75 rows on an India search were the sentinel, 16 of them
 * on-site, and of 11,037 on-site sentinel rows only 166 carried any country or city signal.
 *
 * Both directions are asserted. The first is the fix; the second is the one a careless edit breaks, because the
 * owner's rule (9 Dec) is that a bare remote or region-only location IS remote-anywhere and keeps the sentinel.
 */
describe("a location the board never gave is not remote-anywhere", () => {
  it("no longer claims the sentinel for 'unspecified'", () => {
    expect(detectCountryCode("unspecified")).toBeNull();
    expect(detectCountryCode("Unspecified")).toBeNull();
    expect(detectCountryCode("  unspecified  ")).toBeNull();
  });

  it("still claims it for a board that says remote, worldwide or a region", () => {
    for (const location of ["Remote", "Worldwide", "EMEA", "Anywhere", "Work from anywhere", "Global"]) {
      expect(detectCountryCode(location), `${location} must keep the sentinel`).toBe("XX");
    }
  });
});

/**
 * A country the location text does not assert is not a restriction (29 Dec 2026).
 *
 * Owner's own report, 29 Dec 10:39: "Proo me jo pills ka dikkat tha wo usko thk karoo." Measured as a Pro reader with
 * job function Marketing + Remote + past 3 days + country India: 24 rows, none of them matching the filters, with the
 * country params dropped and the 11 strict rows served. The pills were right; the country predicate was reading an
 * employer's address as an eligibility rule.
 *
 * The sentinel used to fire only when the board supplied no country field, so a row whose location read "Remote" and
 * whose board also carried a country was stamped with that country and then deleted from every other country's search.
 *
 * #4173's rule is unchanged and these cells keep it: a country the LOCATION TEXT names - "Remote - US", "Remote -
 * Germany" - is the employer saying where the job is limited to, and it wins over the board's field. Only an inherited
 * country stops being read as a restriction.
 */
describe("a remote row's board country is an address, not a restriction", () => {
  it("a bare Remote with a board country is remote-anywhere, not the board's country", () => {
    expect(detectCountryCode("Remote", "CA")).toBe("XX");
    expect(detectCountryCode("remote", { countryCode: "US" })).toBe("XX");
    expect(detectCountryCode("Worldwide", "DE")).toBe("XX");
  });

  it("a country the location text names still wins over the board's field", () => {
    expect(detectCountryCode("Remote - US", "DE")).toBe("US");
    expect(detectCountryCode("Remote - Germany", "US")).toBe("DE");
  });

  it("a work model is not a geography, so the board's country still applies to it", () => {
    expect(detectCountryCode("Hybrid", "United States")).toBe("US");
    expect(detectCountryCode("In-Office", { countryCode: "IN" })).toBe("IN");
    expect(detectCountryCode("", { country: "France" })).toBe("FR");
  });
});
