import { describe, expect, it } from "vitest";
import { COUNTRY_CENTROIDS, resolveLocation, TRUSTED_CITIES } from "../geo/cities";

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

  // Pinned current behaviour that looks wrong: nothing here names a country, so the alias still answers.
  it("PINNED: a US state code alone does not move Richmond out of Vancouver", () => {
    expect(resolveLocation("Richmond, VA", null, null, null).name).toBe("Vancouver");
    expect(resolveLocation("Richmond, VA", "US", null, null).name).toBe("United States");
  });
});
