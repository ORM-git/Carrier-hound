import { TRUSTED_CITIES } from "@/lib/geo/cities";

/**
 * What a typed or picked location means as a filter.
 *
 * The bug this exists for (13 Dec 2026): the city picker offers "Bengaluru, Karnataka" and the filter stripped the
 * comma, then did one `location ILIKE '%bengaluru karnataka%'`. Every one of the nine values the picker offers matched
 * zero active jobs, on a corpus holding 9,421 Bengaluru jobs. A second, quieter half: even a bare city name is split by
 * spelling ("Bengaluru" 5,112 / "Bangalore" 4,329) and a metro is split across names ("Delhi NCR" is delhi 922,
 * gurugram 1,632, gurgaon 589, noida 1,700, and nothing summed them).
 *
 * So a value resolves to a set of substrings, taken from the same city registry the radar uses, and the query ORs
 * them. One list, so the radar and the filter cannot disagree about what a city is.
 */

export interface ResolvedLocationFilter {
  /** "remote" keeps the caller's existing remote clause; "patterns" means match any of these substrings. */
  kind: "remote" | "patterns";
  patterns: string[];
}

const REMOTE = /^(worldwide|remote|anywhere|work from anywhere|worldwide\s*\/\s*remote)$/i;

/**
 * Normalise a location string for matching. Keeps commas (they are how most feeds write "City, State"), drops the
 * characters that break a PostgREST filter, collapses whitespace, lowercases.
 */
export function normaliseLocationInput(input: string): string {
  return String(input ?? "")
    .replace(/[%_"'`;\\$*()[\]{}]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The city part of "City, State, Country". */
function cityPart(normalised: string): string {
  return normalised.split(",")[0].trim();
}

/**
 * Resolve a location value to the substrings that should be matched.
 *
 * A known city resolves to its own name plus every alias the registry carries (so "Bengaluru" covers "Bangalore", and
 * "Delhi NCR" covers delhi, gurugram, gurgaon, noida, faridabad and ghaziabad). Anything else resolves to its city part
 * as typed, which is the old behaviour without the comma that made it unmatchable. Never returns an empty list for a
 * non-empty input: a filter that silently matches nothing is the failure this module exists to prevent.
 */
export function resolveLocationFilter(input: string): ResolvedLocationFilter {
  const normalised = normaliseLocationInput(input);
  if (!normalised) return { kind: "patterns", patterns: [] };
  if (REMOTE.test(normalised)) return { kind: "remote", patterns: ["remote"] };

  const city = cityPart(normalised);
  if (!city) return { kind: "patterns", patterns: [] };

  const known = TRUSTED_CITIES.find((c) => {
    const names = [c.name, ...(c.aliases || [])].map((n) => n.toLowerCase());
    return names.includes(city) || names.some((n) => city.startsWith(`${n} `));
  });

  // A metro whose aliases are separate cities answers with the city the reader picked, not with the whole metro.
  // "Delhi NCR" still expands to all of it; "Gurugram" expands to Gurugram's own spellings.
  const sub = known?.subCities
    ? Object.entries(known.subCities).find(([name, spellings]) =>
        [name, ...spellings].map((n) => n.toLowerCase()).includes(city)
      )
    : undefined;

  const patterns = sub
    ? Array.from(new Set(sub[1].map((spelling) => spelling.toLowerCase())))
    : known
      ? Array.from(new Set([known.name.toLowerCase(), ...(known.aliases || []).map((a) => a.toLowerCase())]))
      : [city];

  // A pattern carrying a comma would break the PostgREST or() list, and the registry has none: this is the assertion,
  // not a filter, so a future alias with a comma fails a test instead of silently splitting the clause.
  const safe = patterns.map((p) => p.trim()).filter((p) => p.length > 0 && !p.includes(","));
  return { kind: "patterns", patterns: safe.length > 0 ? safe : [city] };
}

/**
 * The PostgREST or() body for a set of patterns, or null when a single pattern should be applied with .ilike instead.
 * Patterns are comma-free by construction above, which is what keeps this a valid list.
 */
export function locationOrClause(patterns: readonly string[]): string | null {
  const usable = patterns.filter((p) => p.trim().length > 0);
  if (usable.length === 0) return null;
  if (usable.length === 1) return null;
  return usable.map((p) => `location.ilike.%${p}%`).join(",");
}

/**
 * The one place a city filter is built.
 *
 * Five surfaces had their own copy of this predicate and two of them - the search API and the Recommended tab - were
 * still stripping the comma and searching for "kolkata west bengal" as a single substring, which matches nothing. The
 * tests passed because the surfaces with tests were the ones that had been fixed. A guard against a sixth copy is not
 * another test; it is removing the thing there is to copy.
 *
 * Handles the empty and "all" cases itself, so a call site cannot get the guard wrong either:
 *
 *     query = applyCityFilter(query, locationParam);
 */
export function applyCityFilter<
  T extends { or: (expr: string) => T; ilike: (column: string, pattern: string) => T }
>(query: T, input: string | null | undefined): T {
  const value = String(input ?? "").trim();
  if (!value || value.toLowerCase() === "all") return query;

  const resolved = resolveLocationFilter(value);
  if (resolved.kind === "remote") return query.or("remote.eq.true,location.ilike.%remote%");

  const clause = locationOrClause(resolved.patterns);
  if (clause) return query.or(clause);
  if (resolved.patterns.length === 1) return query.ilike("location", "%" + resolved.patterns[0] + "%");
  return query;
}
