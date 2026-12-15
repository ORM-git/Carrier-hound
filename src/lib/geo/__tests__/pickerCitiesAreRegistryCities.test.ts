/**
 * Every city the picker offers must be a city the registry knows (13 Dec 2026).
 *
 * The city picker and the city registry were two lists that had drifted: the picker offered nine locations, the
 * registry carried six of those cities. A city the registry does not carry gets no alias expansion - it falls back to
 * the one string the reader typed - and it gets no radar row either, so its jobs are invisible in every city view at
 * once. Nothing connected the two lists, so nothing failed when they disagreed.
 *
 * This is that connection. It fails the day the picker grows a city the registry has not been told about, which is the
 * only way the two can drift apart again.
 */
import { describe, expect, it } from "vitest";
import { LOCATION_OPTIONS } from "@/data/onboardingCategories";
import { TRUSTED_CITIES } from "@/lib/geo/cities";

const isRemoteOption = (value: string) => /remote|worldwide|anywhere/i.test(value);

/** The city part of a picker value: "Bengaluru, Karnataka" -> "bengaluru", "Delhi NCR (Delhi, ...)" -> "delhi ncr". */
const cityPart = (value: string) => value.split("(")[0].split(",")[0].trim().toLowerCase();

const known = (city: string) =>
  TRUSTED_CITIES.find((c) => {
    const names = [c.name, ...(c.aliases || [])].map((n) => n.toLowerCase());
    return names.includes(city);
  });

describe("the picker's cities are the registry's cities", () => {
  it("every city value the picker offers exists in TRUSTED_CITIES", () => {
    for (const value of LOCATION_OPTIONS as string[]) {
      if (isRemoteOption(value)) continue;
      const city = cityPart(value);
      expect(known(city), `${value} is offered by the picker but TRUSTED_CITIES has no "${city}"`).toBeTruthy();
    }
  });

  it("Kolkata and Ahmedabad are registry cities, not fallbacks", () => {
    // Both are picker values that the registry did not carry until this change, so both were single-string fallbacks.
    expect(TRUSTED_CITIES.some((c) => c.id === "kolkata" && c.countryCode === "IN")).toBe(true);
    expect(TRUSTED_CITIES.some((c) => c.id === "ahmedabad" && c.countryCode === "IN")).toBe(true);
  });

  it("carries the spelling the corpus actually uses for Kolkata", () => {
    // One active job in the corpus is spelled "Calcutta" (13 Dec 2026). An unlisted alias is a job no city view shows.
    const kolkata = TRUSTED_CITIES.find((c) => c.id === "kolkata")!;
    expect([kolkata.name, ...(kolkata.aliases || [])].map((n) => n.toLowerCase())).toContain("calcutta");
  });

  it("gives the two new cities usable coordinates", () => {
    for (const id of ["kolkata", "ahmedabad"]) {
      const c = TRUSTED_CITIES.find((x) => x.id === id)!;
      const [lng, lat] = c.coordinates;
      // GeoJSON order, and both inside India's bounding box.
      expect(lng).toBeGreaterThan(68);
      expect(lng).toBeLessThan(98);
      expect(lat).toBeGreaterThan(6);
      expect(lat).toBeLessThan(36);
    }
  });
});
