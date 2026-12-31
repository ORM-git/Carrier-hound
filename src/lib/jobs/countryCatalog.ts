import { COUNTRY_CODE_TO_NAME } from "@/lib/countries";

/**
 * The country list the location filter offers, built from the cached radar aggregate (public.radar_aggregate_cache),
 * which already counts active jobs per country.
 *
 * On 14 Dec the picker offered ~45 countries while the corpus carried 192 distinct country codes, so a reader could
 * not filter for most of the countries we hold jobs in. "XX" is the remote-anywhere sentinel (owner rule, 9 Dec;
 * countries.ts COUNTRY_REMOTE_ANYWHERE_CODE), not "no country" - a NULL code is "no country". It is never offered as
 * a country because it is not one; a code with no active jobs is not offered either.
 */
export interface CountryOptionWithCount {
  code: string;
  name: string;
  count: number | null;
}

export function countriesFromAggregate(countries: Record<string, { total?: number; name?: string }> | null | undefined): CountryOptionWithCount[] {
  const out: CountryOptionWithCount[] = [];
  for (const [code, value] of Object.entries(countries || {})) {
    const c = String(code || "").toUpperCase();
    if (!c || c === "XX" || c.length !== 2) continue;
    const count = typeof value?.total === "number" && value.total > 0 ? value.total : 0;
    if (count <= 0) continue;
    const name = value?.name || COUNTRY_CODE_TO_NAME[c] || c;
    out.push({ code: c, name, count });
  }
  return out.sort((a, b) => (b.count ?? 0) - (a.count ?? 0));
}

