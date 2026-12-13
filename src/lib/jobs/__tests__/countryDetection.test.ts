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
    ["Netherlands", "NL"],
    ["Amsterdam, Nederland", "NL"],
  ];

  for (const [location, code] of cases) {
    it(`${JSON.stringify(location)} resolves to ${code}`, () => {
      expect(detectCountryCode(location)).toBe(code);
    });
  }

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

describe("the deliberate trades in the curated city list", () => {
  // A city in the curated list outranks a trailing code, because the code is ambiguous and the city is not. These
  // two are the trades that decision makes, pinned so neither reads as a bug later:
  it("Amsterdam, NH is the Netherlands, not New Hampshire", () => {
    // The class: a globally unique city whose country uses a province abbreviation that collides with a US state
    // code. NH is North Holland and New Hampshire. Changing this means removing amsterdam from
    // UNAMBIGUOUS_NON_US_CITIES, and then every Netherlands row filed "City, NH" goes to the United States.
    expect(detectCountryCode("Amsterdam, NH")).toBe("NL");
    expect(detectCountryCode("Amsterdam, Netherlands")).toBe("NL");
  });
  it("Bogota, NJ reads as Colombia, and that is the accepted cost", () => {
    // CO is Colombia's ISO code and Colorado's state code, and "Bogota, CO" is far more common than Bogota, New
    // Jersey. Reversing the order to fix the borough would file every Bogota row under Colorado.
    expect(detectCountryCode("Bogota, CO")).toBe("CO");
    expect(detectCountryCode("Bogota, NJ")).toBe("CO");
  });
});

describe("ranked evidence: an explicit country outranks a city mapping", () => {
  // The defect: "Melbourne, Victoria, Australia" returned null because Victoria is also a city in Canada and
  // Newcastle is also in the UK - a city mapping collided with the country the string states outright.
  it("a city that exists in two countries no longer hides the country the string names", () => {
    expect(detectCountryCode("Melbourne, Victoria, Australia")).toBe("AU");
    expect(detectCountryCode("Newcastle, Australia")).toBe("AU");
    expect(detectCountryCode("Perth, WA, Australia")).toBe("AU");
    expect(detectCountryCode("Sydney, New South Wales, Australia")).toBe("AU");
  });

  it("a region that contains a country's name is not that country", () => {
    // "New South Wales" contains "Wales". A rule that searched inside a part for a country name filed Sydney
    // jobs under the United Kingdom; there is no such rule now, and the honest answer is null.
    // Not Wales, and not null: with the state/city steps ranked below the country name, Sydney's own city entry
    // answers Australia. The rule that must never come back is the one that read "Wales" inside the region name.
    expect(detectCountryCode("Sydney, New South Wales")).toBe('AU');
    expect(detectCountryCode("New Mexico")).toBe("US"); // a US state, named as one
    // Known residue, not fixed here: the pre-existing full-string country-name scan still turns "New England"
    // into GB. Rare in postings, and removing that scan is a separate change with its own blast radius.
  });

  it("separate places that resolve to different countries stay null", () => {
    expect(detectCountryCode("London; Singapore")).toBeNull();
    expect(detectCountryCode("New York; Toronto GTA; San Francisco")).toBeNull();
    expect(detectCountryCode("Toronto, Canada; Chicago, United States")).toBeNull();
  });

  it("a city qualified by a state or province resolves on the state", () => {
    // The same weak signal is right in one string and wrong in the next, which is why the state wins.
    expect(detectCountryCode("London, Alabama")).toBe("US");
    expect(detectCountryCode("London, Ontario")).toBe("CA");
    expect(detectCountryCode("Vancouver, WA")).toBe("US");
    expect(detectCountryCode("Longview, WA; Vancouver, WA")).toBe("US");
    expect(detectCountryCode("Austin, TX")).toBe("US");
    expect(detectCountryCode("San Francisco, CA")).toBe("US");
  });

  it("a city with no country anywhere stays null rather than guessing", () => {
    expect(detectCountryCode("Palo Alto")).toBeNull();
  });
});

describe("code runs: the first code is the country unless the second part is a US state", () => {
  it("a code run whose second part is a US state is a country+state pair", () => {
    expect(detectCountryCode("US-CA-Dublin")).toBe("US");
    expect(detectCountryCode("US-TX-HOUSTON-575 N. DAIRY ASHFORD RD")).toBe("US");
    expect(detectCountryCode("US-TX-OTHER TEXAS")).toBe("US");
  });
  it("a code run whose second part is not a US state is a country prefix", () => {
    // NEUQUEN is an Argentine province, not Arkansas. KUL is Kuala Lumpur, SHANGHAI is a city.
    expect(detectCountryCode("AR-NEUQUEN -Calle Mza 65 Parque Industrial")).toBe("AR");
    expect(detectCountryCode("MY-KUL-KUALA LUMPUR-21ST FLOOR MENARA TAN & TAN")).toBe("MY");
    expect(detectCountryCode("CN-SHANGHAI-1, HUA TUO RD.")).toBe("CN");
  });
  it("a province code keeps the country reading", () => {
    expect(detectCountryCode("CA-AB-BROOKS-1204 2ND STREET WEST")).toBe("CA");
    expect(detectCountryCode("GB-NEWCASTLE-UPON-TYNE-WINCOMBLEE ROAD")).toBe("GB");
  });
});

describe("a trailing code that is both a US state and a country", () => {
  it("a middle segment that is not a US state makes the code the country", () => {
    expect(detectCountryCode("Tel Aviv-Yafo, Tel Aviv District, IL")).toBe("IL");
    expect(detectCountryCode("Chennai, Chennai-MRV-AD, IN")).toBe("IN");
    expect(detectCountryCode("Mumbai A.O, MUM-KND-AFS(AD), IN")).toBe("IN");
  });
  it("no middle segment keeps the state reading", () => {
    expect(detectCountryCode("Chicago, IL")).toBe("US");
    expect(detectCountryCode("Denver, CO")).toBe("US");
    expect(detectCountryCode("Austin, TX, US")).toBe("US");
  });
});
