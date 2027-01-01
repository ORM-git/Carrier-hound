import { countryCodeOrNoneClause, getCountryCodeClause } from "@/lib/countries";
import { cityInOwnCountryPattern, TRUSTED_CITIES, type GeoLocation } from "@/lib/geo/cities";

/**
 * The city predicate behind one radar pin, shared by the aggregate that counts the pin and the
 * route that lists its jobs. They have to agree: a pin whose number the drawer cannot page
 * through is the bug this exists to prevent.
 */
export interface RadarCityBucket {
  id: string;
  name: string;
  orFilter: string;
  /**
   * The same country rule `resolveLocation` applies to the pin: a job coded to another country is not this city's
   * ("Vancouver, WA"). A job with no country code stays in, because the pin counts it too.
   */
  countryFilter: string | null;
  /**
   * For the jobs with no country code: their text must not put this city in another country ("Vancouver, WA",
   * "Cambridge, ON"), again as `resolveLocation` reads it. Null when no other country has a city of this name.
   */
  uncodedFilter: string | null;
}

/** What a city token in a URL actually means. */
export type RadarCityResolution =
  | { kind: "city"; bucket: RadarCityBucket }
  | { kind: "ambiguous"; token: string; cities: Array<{ id: string; name: string }> }
  | { kind: "unknown" };

function bucketFor(city: GeoLocation): RadarCityBucket {
  const parts = [`location.ilike.%${city.name}%`];
  for (const alias of city.aliases || []) {
    if (alias.toLowerCase() === city.name.toLowerCase()) continue;
    parts.push(`location.imatch.\\y${alias}\\y`);
  }
  const orFilter = parts.join(",");
  const inOwnCountry = cityInOwnCountryPattern(city);
  return {
    id: city.id,
    name: city.name,
    orFilter,
    countryFilter: countryCodeOrNoneClause(city.countryCode),
    // orFilter is repeated so that Postgres, which runs the cheapest filter first, leaves the long pattern for the few
    // rows that already matched the city. Quoted, because the pattern holds commas and parentheses.
    uncodedFilter:
      inOwnCountry &&
      `${getCountryCodeClause(city.countryCode)},and(or(${orFilter}),location.imatch."${inOwnCountry}")`,
  };
}

/**
 * Resolve a URL's city token to a pin.
 *
 * The registry already answers every spelling of a city: `bangalore` is an alias of the `blr` entry, whose canonical
 * name is Bengaluru (owner, 20 Dec 2026), and the filter and the pin's count both fold the two. This lookup did not -
 * it matched `id` or `name` only and never `aliases`, so `/api/radar/jobs?city=bangalore` answered 400 UNKNOWN_CITY
 * while `?city=bengaluru` and `?city=blr` answered 200 (measured live, 23 Dec 2026, build `dbc877e3f4f3`).
 *
 * Two rules, and the order matters:
 *  - a city's own id or name always wins. Both clients send the id (`JobRadarGlobe.tsx:578`,
 *    `cmGlobe/runtime.ts:296`), and refusing an id because some OTHER city also lists it as an alias would empty that
 *    pin's drawer.
 *  - an alias answers only when exactly one city claims it. `gurgaon` and `gurugram` are listed by both the
 *    `gurugram` city and `delhi-ncr`, so answering by array order would make the result depend on the registry's line
 *    order - a rule nobody can read. That token is refused and both claimants are named; which city owns it is the
 *    owner's product call (whether Gurugram is its own pin or part of Delhi NCR), not this function's.
 */
export function resolveRadarCity(rawCity: string): RadarCityResolution {
  const wanted = (rawCity || "").trim().toLowerCase();
  if (!wanted) return { kind: "unknown" };

  const own = TRUSTED_CITIES.find(
    (c) => c.id.toLowerCase() === wanted || c.name.toLowerCase() === wanted
  );
  if (own) return { kind: "city", bucket: bucketFor(own) };

  const aliased = TRUSTED_CITIES.filter((c) =>
    (c.aliases || []).some((alias) => alias.trim().toLowerCase() === wanted)
  );
  if (aliased.length === 0) return { kind: "unknown" };
  if (aliased.length > 1) {
    return { kind: "ambiguous", token: wanted, cities: aliased.map((c) => ({ id: c.id, name: c.name })) };
  }
  return { kind: "city", bucket: bucketFor(aliased[0]) };
}

/**
 * The bucket for one city token, or null.
 *
 * An ambiguous token answers null, exactly as an unknown one does, so no caller can quietly get one of the two
 * claimants. A caller that wants to tell a reader why should use `resolveRadarCity`.
 */
export function radarCityBucket(rawCity: string): RadarCityBucket | null {
  const resolved = resolveRadarCity(rawCity);
  return resolved.kind === "city" ? resolved.bucket : null;
}
