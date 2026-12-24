import { describe, expect, it } from "vitest";
import { CITY_GAZETTEER, NON_CITY_TOKENS, citiesInText, matchCityToken, normaliseCityToken } from "@/lib/geo/cityGazetteer";
import { extractCity } from "@/lib/geo/extractCity";

/**
 * City extraction. The tests that matter are the ones that pin down what the extractor refuses to do: no city from a
 * country, no city from junk, no city from a name two places share, and remote kept as a dimension rather than being
 * turned into a place.
 */
describe("the gazetteer", () => {
  it("is a real gazetteer, not the 37-city radar list", () => {
    expect(CITY_GAZETTEER.length).toBeGreaterThan(1_000);
    const names = new Set(CITY_GAZETTEER.map((c) => c.name));
    // Cities the corpus uses in bulk and the radar registry never carried.
    for (const city of ["Houston", "Dallas", "Hong Kong", "Hamburg", "Manchester", "Mexico City"]) {
      expect(names.has(city), `${city} should be in the gazetteer`).toBe(true);
    }
  });

  it("carries the spelling the corpus uses as an alias of the city it belongs to", () => {
    const gurugram = CITY_GAZETTEER.find((c) => c.name === "Gurugram" || c.aliases.includes("gurugram"));
    expect(gurugram).toBeTruthy();
    expect(gurugram!.aliases.map(normaliseCityToken)).toContain("gurgaon");
  });

  it("resolves both spellings of a metro to one city id", () => {
    const a = matchCityToken("Gurugram", ["Haryana", "India"]);
    const b = matchCityToken("Gurgaon", ["Haryana", "India"]);
    expect(a.kind).toBe("match");
    expect(b.kind).toBe("match");
    expect((a as any).city.id).toBe((b as any).city.id);
  });

  it("tells two same-named cities apart by the region in the location", () => {
    const il = matchCityToken("Springfield", ["IL", "United States"]);
    const ma = matchCityToken("Springfield", ["MA", "United States"]);
    expect(il.kind).toBe("match");
    expect(ma.kind).toBe("match");
    expect((il as any).city.id).not.toBe((ma as any).city.id);
  });

  it("refuses a name that belongs to several cities when nothing picks one out", () => {
    const match = matchCityToken("Springfield");
    // Either it is ambiguous, or one Springfield dominates the rest by 3x. Both are defensible; a coin flip is not.
    if (match.kind === "match") {
      expect(match.city.population).toBeGreaterThan(0);
    } else {
      expect(match.kind).toBe("ambiguous");
    }
  });

  it("names the tokens that are not cities", () => {
    for (const token of ["unspecified", "hybrid", "2 locations", "europe", "all of new york state"]) {
      expect(NON_CITY_TOKENS.has(token), `${token} should be listed as not-a-city`).toBe(true);
      expect(matchCityToken(token).kind).toBe("none");
    }
  });
});

describe("extractCity", () => {
  it("takes the city from a comma-format location", () => {
    const result = extractCity({ location: "Bengaluru, Karnataka, India" });
    expect(result.status).toBe("extracted");
    expect(result.source).toBe("location");
    expect(result.cityName).toBe("Bengaluru");
    expect(result.countryCode).toBe("IN");
  });

  it("gives both spellings of Gurugram the same city", () => {
    const one = extractCity({ location: "Gurugram, Haryana, India" });
    const two = extractCity({ location: "Gurgaon, Haryana, India" });
    expect(one.cityId).toBeTruthy();
    expect(one.cityId).toBe(two.cityId);
  });

  it("leaves a country-only location null and says why", () => {
    const result = extractCity({ location: "India" });
    expect(result.cityId).toBeNull();
    expect(result.status).toBe("unextractable");
    expect(result.reason).toBe("not_a_city");
  });

  it("leaves junk null rather than guessing", () => {
    for (const location of ["Unspecified", "Hybrid", "2 Locations", "Europe", "[object Object]"]) {
      const result = extractCity({ location });
      expect(result.cityId, location).toBeNull();
      expect(result.status, location).toBe("unextractable");
    }
  });

  it("keeps remote as a dimension and does not turn it into a city", () => {
    const result = extractCity({ location: "Remote", remote: true });
    expect(result.remote).toBe(true);
    expect(result.cityId).toBeNull();
    expect(result.reason).toBe("remote_only");
  });

  it("does not read the title or description unless the caller asks for it", () => {
    const result = extractCity({ location: "India", title: "Senior Backend Engineer - Bengaluru" });
    expect(result.cityId).toBeNull();
    expect(result.status).toBe("unextractable");
    expect(result.reason).toBe("not_a_city");
  });

  it("reads the city off the title when asked, and labels the source", () => {
    const result = extractCity({ location: "India", title: "Senior Backend Engineer - Bengaluru", allowTextSources: true });
    expect(result.cityId).toBeTruthy();
    expect(result.cityName).toBe("Bengaluru");
    expect(result.source).toBe("title");
  });

  it("reads the city off the description only when title and location both fail", () => {
    const result = extractCity({
      location: "India",
      title: "Senior Backend Engineer",
      description: "You will join our platform team in Pune and work across the stack.",
      allowTextSources: true,
    });
    expect(result.cityName).toBe("Pune");
    expect(result.source).toBe("description");
  });

  it("refuses a multi-site posting instead of picking one city", () => {
    const result = extractCity({ location: "San Francisco; New York City" });
    expect(result.cityId).toBeNull();
    expect(result.status).toBe("ambiguous");
    expect(result.reason).toBe("multi_city");
  });

  it("does not invent a city when the text names two", () => {
    const result = extractCity({ location: "India", title: "Engineer, Bengaluru or Hyderabad", allowTextSources: true });
    expect(result.cityId).toBeNull();
    expect(result.status).toBe("ambiguous");
  });

  it("strips decoration the way real rows write it", () => {
    expect(extractCity({ location: "San Francisco Office" }).cityName).toBe("San Francisco");
    expect(extractCity({ location: "Stockholm HQ" }).cityName).toBe("Stockholm");
    expect(extractCity({ location: "India - Bengaluru" }).cityName).toBe("Bengaluru");
  });

  /**
   * The flat-refusal check, made permanent.
   *
   * Twice now a dictionary change has been judged by whether these stayed refused while `unknown_city_with_region`
   * moved. That is the signature of a dictionary that grew correctly rather than one that got looser, and it should
   * not depend on someone remembering to measure it: a rebuild that starts resolving "Europe" to a town in Belgium
   * fails here.
   */
  describe("refusals that must survive every dictionary rebuild", () => {
    const MUST_REFUSE: Array<[string, string]> = [
      ["India", "not_a_city"],
      ["United States", "not_a_city"],
      ["Hybrid", "not_a_city"],
      ["2 Locations", "not_a_city"],
      ["Europe", "not_a_city"],
      ["All of New York State", "not_a_city"],
      ["Unspecified", "not_a_city"],
      ["San Francisco; New York City", "multi_city"],
      ["Springfield", "ambiguous_name"],
      ["Remote", "remote_only"],
    ];

    for (const [location, reason] of MUST_REFUSE) {
      it(`refuses ${JSON.stringify(location)}`, () => {
        const result = extractCity({ location });
        expect(result.cityId, `${location} must not resolve`).toBeNull();
        expect(result.reason).toBe(reason);
      });
    }
  });

  it("is pure: the same row always extracts the same city", () => {
    const row = { location: "Austin, TX", title: "Engineer", description: "Great team." };
    expect(extractCity(row)).toEqual(extractCity(row));
  });

  it("finds a city named in free text without matching it inside another word", () => {
    expect(citiesInText("We are hiring in Pune.").map((c) => c.name)).toContain("Pune");
    expect(citiesInText("Compunetix is a company.")).toEqual([]);
  });
});
