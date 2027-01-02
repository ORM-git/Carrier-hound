import { describe, expect, it } from "vitest";
import { COUNTRY_CENTROIDS, resolveLocation, TRUSTED_CITIES } from "../geo/cities";
import { radarCityBucket } from "../geo/radarCityBucket";

describe("cov: geo/cities resolveLocation", () => {
  it("returns the unlocated bucket for null/empty input", () => {
    for (const loc of [null, undefined, "", "   "]) {
      expect(resolveLocation(loc, null, null, null)).toEqual({
        type: "unlocated",
        id: "unlocated",
        name: "Unlocated",
        countryCode: null,
        region: "global",
        coordinates: null,
      });
    }
  });

  it("detects worldwide remote from eligibility or location wording", () => {
    expect(resolveLocation("Remote", null, "remote", "worldwide").type).toBe("worldwide_remote");
    expect(resolveLocation("Remote - Anywhere", null, null, null).type).toBe("worldwide_remote");
    expect(resolveLocation("Remote (Work from anywhere)", null, null, null).id).toBe("worldwide-remote");
  });

  it("does not treat country-restricted remote as worldwide", () => {
    const res = resolveLocation("Remote", "US", "remote", "country");
    expect(res.type).toBe("country");
    expect(res.countryCode).toBe("US");
  });

  it("matches a city by name and by alias, case-insensitively", () => {
    expect(resolveLocation("San Francisco, CA", null, null, null).id).toBe("sf-bay");
    const blr = resolveLocation("Bengaluru, Karnataka", null, null, null);
    // The display name is the data's, not the test's: e6d1e6523 settled on one spelling in the registry ("Bengaluru"),
    // and this cell kept asserting the old one, so vitest shard 1 was red on every PR that ran it. The alias matching
    // this cell exists to prove is unchanged - "Bengaluru, Karnataka" still resolves to the city `blr`.
    expect(blr).toMatchObject({ type: "city", name: "Bengaluru", countryCode: "IN", region: "asia_pac" });
    // ef3c4657c made Gurugram its own city, so the upper-case spelling returns the city and not the metro. The cell was
    // asserting the metro's name, which the registry stopped returning.
    expect(resolveLocation("GURUGRAM", null, null, null).name).toBe("Gurugram");
  });

  it("aliases match on word boundaries, not inside other words", () => {
    // "sf" alias must not fire inside "Transfer"; no other signal -> unlocated.
    expect(resolveLocation("Transfer Station", null, null, null).type).toBe("unlocated");
  });

  it("falls back to the country centroid from country code, normalising case", () => {
    const res = resolveLocation("Somewhere small", "in", null, null);
    expect(res).toMatchObject({ type: "country", id: "country-in", name: "India", countryCode: "IN" });
    expect(res.coordinates).toEqual(COUNTRY_CENTROIDS.IN.coordinates);
  });

  it("infers the country from location words when no code is given", () => {
    expect(resolveLocation("Lyon, France", null, null, null).countryCode).toBe("FR");
    expect(resolveLocation("Remote, USA", null, null, null).countryCode).toBe("US");
    expect(resolveLocation("Leeds, England", null, null, null).countryCode).toBe("GB");
  });

  it("returns unlocated for an unknown country code with no city match", () => {
    expect(resolveLocation("Lagos", "NG", null, null).type).toBe("unlocated");
  });

  it("supports centroid-only countries via code (IL, KR, RS have no name inference)", () => {
    expect(resolveLocation("Haifa", "IL", null, null).name).toBe("Israel");
    expect(resolveLocation("Haifa, Israel", null, null, null).type).toBe("unlocated");
  });

  it("has unique city ids and [lng, lat] coordinates in range", () => {
    const ids = TRUSTED_CITIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of TRUSTED_CITIES) {
      expect(Math.abs(c.coordinates[0])).toBeLessThanOrEqual(180);
      expect(Math.abs(c.coordinates[1])).toBeLessThanOrEqual(90);
    }
  });

  // These three were pinned as "looks wrong, runtime not changed" until 31 Dec 2026.
  it("a city counts only when it is in the job's country", () => {
    expect(resolveLocation("London, Ontario", "CA", null, null)).toMatchObject({ type: "country", name: "Canada" });
    expect(resolveLocation("Vancouver, WA", "US", null, null)).toMatchObject({ type: "country", name: "United States" });
    expect(resolveLocation("London, UK", "GB", null, null).name).toBe("London");
    // Two cities, one country code: the city in that country, not the first in the list.
    expect(resolveLocation("New York / London", "GB", null, null).name).toBe("London");
  });

  it("with no country code, a country named in the text rules out a city elsewhere", () => {
    // Boston lists "cambridge" as an alias. The English one is not a London suburb, so it is the country, not a city.
    expect(resolveLocation("Cambridge, UK", null, null, null)).toMatchObject({ type: "country", name: "United Kingdom" });
    expect(resolveLocation("Cambridge, MA", null, null, null).name).toBe("Boston");
    // New England is not England.
    expect(resolveLocation("Boston, New England", null, null, null).name).toBe("Boston");
  });

  it("reads a trailing 'U.S.' and 'U.K.' as the country", () => {
    expect(resolveLocation("San Diego, U.S.", null, null, null)).toMatchObject({ type: "country", countryCode: "US" });
    expect(resolveLocation("Leeds, U.K.", null, null, null)).toMatchObject({ type: "country", countryCode: "GB" });
  });

  it("with no country code, a US state written against the city rules it out", () => {
    for (const loc of [
      "Vancouver, WA",
      "WA-Vancouver-98665",
      "Roseville, CA; Vancouver, WA",
      "Richmond, VA",
      "US-WA-Vancouver",
      "Dublin, OH",
      "Warsaw, Indiana",
    ]) {
      expect(resolveLocation(loc, null, null, null), loc).toMatchObject({ type: "country", countryCode: "US" });
    }
    // Another place in the list still answers for itself.
    expect(resolveLocation("London, KY; London, UK", null, null, null).name).toBe("London");
  });

  it("a state's name after another place is the state, not the pin that shares its name", () => {
    // "Vancouver, Clark County, Washington" is a Washington job. The DC pin's `washington` alias took it, because the
    // state and the pin share a name and nothing in the text said "DC". Read off the local resolver, main: the DC pin.
    const dc = TRUSTED_CITIES.find((c) => c.id === "washington-dc");
    expect(dc?.name).toBe("Washington DC");
    // Sentinels: the pin still takes the two texts that do name DC, so this cell is about the alias and not the pin.
    expect(resolveLocation("Washington, DC", null, null, null).id).toBe("washington-dc");
    expect(resolveLocation("Washington, D.C.", null, null, null).id).toBe("washington-dc");
    expect(resolveLocation("Vancouver, Clark County, Washington", null, null, null).id).not.toBe("washington-dc");
    // The pin's list runs the same pattern, so the count cannot keep what the pin no longer holds.
    expect(listed("washington-dc", "Vancouver, Clark County, Washington")).toBe(false);
  });

  it("a county and a state settle the place against every state, not only the namesakes listed for the name", () => {
    // Berlin's namesake states are NH, NJ, WI and MD, so a Connecticut town of that name kept the Berlin pin, and
    // Madrid has no NAMESAKES entry at all, so an Iowa town of that name kept the Madrid pin (local, main).
    expect(TRUSTED_CITIES.find((c) => c.id === "berlin")?.countryCode).toBe("DE");
    expect(TRUSTED_CITIES.find((c) => c.id === "madrid")?.countryCode).toBe("ES");
    for (const [loc, cityId] of [
      ["Berlin, Hartford County, CT", "berlin"],
      ["Madrid, Boone County, Iowa", "madrid"],
    ] as const) {
      expect(resolveLocation(loc, null, null, null), loc).toMatchObject({ type: "country", countryCode: "US" });
      expect(listed(cityId, loc), loc).toBe(false);
    }
    // A second city written there is the owner's open question and keeps the pin it has today.
    expect(listed("toronto", "Toronto, Atlanta, GA")).toBe(true);
  });

  it("a code that is not a US state there, or not a state at all, changes nothing", () => {
    const unchanged: Array<[string, string]> = [
      ["Vancouver", "Vancouver"],
      ["Vancouver, BC", "Vancouver"],
      ["Vancouver, CA", "Vancouver"],
      ["Vancouver, BC; Portland, OR", "Vancouver"],
      ["Richmond, British Columbia", "Vancouver"],
      ["London, CA", "London"],
      ["London, or remote", "London"],
      ["Dublin, in-office", "Dublin"],
      ["Berlin, DE", "Berlin"],
      ["Paris, LA DEFENSE", "Paris"],
      ["Amsterdam, NH", "Amsterdam"],
      ["Chennai, TN", "Chennai"],
      ["Tel Aviv, IL", "Tel Aviv"],
    ];
    for (const [loc, name] of unchanged) expect(resolveLocation(loc, null, null, null).name, loc).toBe(name);
  });
});

/** The list's filter for a job with no country code, run the way Postgres runs `~*`. */
function listed(cityId: string, location: string): boolean {
  const bucket = radarCityBucket(cityId)!;
  const city = TRUSTED_CITIES.find((c) => c.id === cityId)!;
  const names = [city.name, ...(city.aliases ?? [])].some((n) => new RegExp(`\\b${n}\\b`, "i").test(location));
  const pattern = /location\.imatch\."([^"]+)"/.exec(bucket.uncodedFilter ?? "")?.[1];
  return names && (!pattern || new RegExp(pattern, "i").test(location));
}

describe("the pin's list, for jobs with no country code", () => {
  // Read off the live Vancouver pin on 1 Jan 2027, build f2503940c0fd. All US, all listed under Vancouver, Canada.
  const US_ROWS = [
    "Vancouver, WA",
    "Bethesda, Maryland, United States; Vancouver, Washington, United States; Waltham, Massachusetts, United States",
    "WA-Vancouver-98665",
    "Vancouver, Washington, United States",
    "Vancouver, Washington",
    "Roseville, CA; Vancouver, WA",
  ];

  it("holds none of the US jobs, and the pin counts none of them", () => {
    expect(US_ROWS.filter((loc) => listed("vancouver", loc))).toEqual([]);
    expect(US_ROWS.filter((loc) => resolveLocation(loc, null, null, null).name === "Vancouver")).toEqual([]);
  });

  it("keeps the ones that name no US state against the city", () => {
    for (const loc of ["Vancouver", "Vancouver, BC", "Burnaby, British Columbia", "Vancouver, BC; Seattle, WA", "Vancouver, CA"]) {
      expect(listed("vancouver", loc), loc).toBe(true);
    }
  });

  it("asks nothing new of a US city with no namesake abroad, or of a job that has a country code", () => {
    expect(radarCityBucket("austin")!.uncodedFilter).toBeNull();
    expect(radarCityBucket("vancouver")!.uncodedFilter).toMatch(/^country_code\.eq\.CA,and\(/);
  });

  it("sends a pattern that means the same to JavaScript, PostgREST and Postgres", () => {
    for (const city of TRUSTED_CITIES) {
      const quoted = /imatch\."(.*)"\)$/.exec(radarCityBucket(city.id)!.uncodedFilter ?? "");
      if (city.countryCode !== "US" || quoted) expect(quoted?.[1], city.id).toMatch(/^[^"\\]+$/);
    }
  });
});

/** Card Q: a code decides the country only for a city that is really there. All with no country code. */
describe("a region code is read against the city", () => {
  const pin = (loc: string) => {
    const at = resolveLocation(loc, null, null, null);
    return at.type === "unlocated" ? "unlocated" : at.name;
  };

  // [location, the pin that used to take it, where it goes, the city whose list must not hold it]
  const MOVED: Array<[string, string, string, string]> = [
    ["Vancouver, Clark County, WA", "Vancouver", "United States", "vancouver"],
    ["Vancouver, Clark County, WA 98661", "Vancouver", "United States", "vancouver"],
    ["WA, Clark County, Vancouver", "Vancouver", "United States", "vancouver"],
    ["Richmond, Henrico County, VA", "Vancouver", "United States", "vancouver"],
    ["Richmond, Wayne County, IN", "Vancouver", "United States", "vancouver"],
    ["Virginia, Richmond", "Vancouver", "United States", "vancouver"],
    ["Richmond, VIC", "Vancouver", "Australia", "vancouver"],
    ["Richmond, SA", "Vancouver", "Australia", "vancouver"],
    ["Cambridge, ON", "Boston", "Canada", "boston"],
    ["London, ON", "London", "Canada", "london"],
    ["Sydney, NS", "Sydney", "Canada", "sydney"],
  ];
  it.each(MOVED)("%s leaves the %s pin for %s", (loc, before, after, cityId) => {
    expect(before).not.toBe(after);
    expect(pin(loc)).toBe(after);
    expect(listed(cityId, loc)).toBe(false);
  });

  // #4414 already took the first off Vancouver, and #4411 the second off Boston's count.
  it.each([
    ["Richmond, VA", "United States", "vancouver"],
    ["Cambridge, UK", "United Kingdom", "boston"],
  ])("%s is %s, and not on the list of %s", (loc, after, cityId) => {
    expect(pin(loc)).toBe(after);
    expect(listed(cityId, loc)).toBe(false);
  });

  // WA, SA and SK are no evidence of the US. Perth, Adelaide, Brisbane and Regina have no pin, and get none. Only
  // "Sydney, WA" moves: it read as Washington.
  it.each([
    ["Perth, WA", "unlocated"],
    ["Adelaide, SA", "unlocated"],
    ["Brisbane, QLD", "unlocated"],
    ["Regina, SK", "unlocated"],
    ["Sydney, NSW", "Sydney"],
    ["Melbourne, VIC", "Melbourne"],
    ["Sydney, WA", "Sydney"],
    ["Sydney, Perth, WA", "Sydney"],
    ["Vancouver, BC; Regina, SK", "Vancouver"],
  ])("%s is %s", (loc, name) => expect(pin(loc)).toBe(name));

  it("a code the city cannot settle leaves the job where it was", () => {
    const stays: Array<[string, string]> = [
      ["Vancouver, Metro Vancouver, BC", "vancouver"],
      ["Vancouver, BC, Seattle, WA", "vancouver"],
      ["Vancouver, Redmond, WA", "vancouver"],
      ["Vancouver or Spokane, WA", "vancouver"],
      ["Richmond, BC, Houston, TX", "vancouver"],
      ["Richmond, CA", "vancouver"],
      ["Toronto, Atlanta, GA", "toronto"],
      ["Dublin, Ireland, Columbus, OH", "dublin"],
      ["Dublin, Austin, TX", "dublin"],
      ["Dublin, Bengaluru, IN", "dublin"],
      ["Bengaluru, Karnataka, IN", "blr"],
      ["Berlin, Brandenburg, DE", "berlin"],
      ["London, Washington, DC", "london"],
      ["Cambridge, MA", "boston"],
      ["Cambridge, Middlesex County, MA", "boston"],
      ["Cambridge, MA, Manchester, UK", "boston"],
    ];
    for (const [loc, cityId] of stays) expect(listed(cityId, loc), loc).toBe(true);
  });

  it("the pin never counts a job its list does not hold", () => {
    const codes = ["", "WA", "VA", "CA", "IN", "DE", "ON", "BC", "SK", "NS", "VIC", "NSW", "SA", "UK", "USA", "Canada", "Ireland"];
    const middles = ["", "Clark County, ", "Seattle, ", "Perth, "];
    for (const city of TRUSTED_CITIES) {
      for (const name of [city.name, ...(city.aliases ?? [])]) {
        for (const loc of middles.flatMap((m) => codes.map((c) => `${name}, ${m}${c}`))) {
          const at = resolveLocation(loc, null, null, null);
          if (at.type === "city") expect(listed(at.id, loc), `${loc} -> ${at.name}`).toBe(true);
        }
      }
    }
  });
});
