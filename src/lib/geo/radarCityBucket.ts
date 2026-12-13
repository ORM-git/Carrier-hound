import { TRUSTED_CITIES } from "@/lib/geo/cities";

/**
 * The city predicate behind one radar pin, shared by the aggregate that counts the pin and the
 * route that lists its jobs. They have to agree: a pin whose number the drawer cannot page
 * through is the bug this exists to prevent.
 */
export interface RadarCityBucket {
  id: string;
  name: string;
  orFilter: string;
}

/**
 * The PostgREST `.or()` argument for one trusted city, mirroring what /api/radar counts:
 * the display name as a substring, plus every alias on a word boundary (so "sf" cannot match
 * Mansfield). Returns null for an id/name that is not in the registry.
 */
export function radarCityBucket(rawCity: string): RadarCityBucket | null {
  const wanted = (rawCity || "").trim().toLowerCase();
  if (!wanted) return null;

  const city = TRUSTED_CITIES.find(
    (c) => c.id.toLowerCase() === wanted || c.name.toLowerCase() === wanted
  );
  if (!city) return null;

  const parts = [`location.ilike.%${city.name}%`];
  for (const alias of city.aliases || []) {
    if (alias.toLowerCase() === city.name.toLowerCase()) continue;
    parts.push(`location.imatch.\\y${alias}\\y`);
  }

  return { id: city.id, name: city.name, orFilter: parts.join(",") };
}
