import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { normalizeUserCountries } from "@/lib/jobs/eligibility";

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

/**
 * The country code a place filter is scoped to, resolved ONCE, by the same normaliser the country clause uses.
 *
 * The clause accepts codes and names alike - `normalizeUserCountries([raw]).codes`, which is what turns "India" into
 * IN - so a predicate comparing the raw string to the stored code drops every row the clause just admitted. Measured
 * shape (19 Dec, the same empty page the country clause's own comment records): `country=India&location=Kota` matched
 * Indian rows in SQL and then served none of them. "any" and "all" are the bar's own clears, so they scope nothing.
 *
 * Resolve here, once, and pass the code to `locationAdmitsRow`. A second normaliser inside the predicate is how the
 * two spellings drift apart again.
 */
export function resolvePlaceCountryCode(raw?: string | null): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (/^(all|any|anywhere|worldwide)$/i.test(value)) return "";
  const codes = normalizeUserCountries([value]).codes;
  return codes.length > 0 ? String(codes[0]).toUpperCase() : "";
}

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
export function normaliseLocationInput(input: string | null | undefined): string {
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

  // A QUALIFIED NAME IS CONSULTED BEFORE THE QUALIFIER IS THROWN AWAY (24 Dec 2026).
  //
  // The registry carries aliases that are qualified on purpose - "cambridge uk" under London, "richmond vic" under
  // Melbourne, "washington dc", "new york city". The old lookup read `cityPart` first, so "Cambridge, UK" became
  // "cambridge" before anything was matched, and the bare token belongs to an EARLIER entry in registry order (Boston
  // lists "cambridge"; Vancouver lists "richmond"). `find` takes the first hit, so a reader who named the country got
  // the other Cambridge - a wrong answer, not a missing one.
  //
  // Measured across the registry: 4 of 143 name+alias tokens resolved to the wrong city, every one of them because a
  // qualified alias could never be reached. Trying the whole string first makes those four unreachable-aliases
  // reachable again and leaves the rest of the table untouched. `cityPart` still runs, unchanged, when the whole
  // string misses - "Bengaluru, Karnataka" resolves exactly as it did before.
  const candidates = [normalised, normalised.replace(/,/g, " ").replace(/\s+/g, " ").trim(), city];

  // EXACT BEFORE PREFIX, AND THE WHOLE STRING BEFORE THE CITY PART. Both orderings matter.
  //
  // The prefix clause (`candidate.startsWith(n + " ")`) is what let "cambridge uk" reach Boston even once the whole
  // string was tried first: Boston lists "cambridge", and "cambridge uk" starts with "cambridge ". London lists
  // "cambridge uk" exactly. So the exact pass has to run across every candidate before any prefix match is allowed,
  // or the longer, more specific alias is still unreachable.
  const namesOf = (c: typeof TRUSTED_CITIES[number]) => [c.name, ...(c.aliases || [])].map((n) => n.toLowerCase());
  const usable = candidates.filter((c) => Boolean(c));

  const exact = usable.reduce<typeof TRUSTED_CITIES[number] | undefined>(
    (hit, candidate) => hit || TRUSTED_CITIES.find((c) => namesOf(c).includes(candidate)),
    undefined,
  );
  const known = exact || usable.reduce<typeof TRUSTED_CITIES[number] | undefined>(
    (hit, candidate) => hit || TRUSTED_CITIES.find((c) => namesOf(c).some((n) => candidate.startsWith(`${n} `))),
    undefined,
  );

  const patterns = known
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
 * Apply a location term to a pool query (the Supabase builder both feed routes use to decide which rows are even
 * considered).
 *
 * WHY THIS EXISTS AT ALL: the alias resolution below already existed, and it could not recover rows the pool had
 * never selected. A filter that runs after the pool has excluded rows cannot add them back, so every normalisation
 * that lives only on the filter or display side is a normalisation that does nothing - a value rewritten after the
 * decision has been made is decoration. Any new alias, spelling rule or place normalisation has to be reachable from
 * here, or it will look correct in the tests and change nothing for a reader. The pool query used to be a bare `location ilike %term%`, so a reader typing "Gurgaon" never let a
 * "Gurugram" row into the pool at all - the alias resolution downstream could not recover rows that were never read.
 *
 * Returns the query it was given, chained, so a caller can keep the same `let query` shape it already has.
 */
export function applyLocationPoolFilter<T extends { or: (clause: string) => T; ilike: (column: string, pattern: string) => T }>(
  query: T,
  input: string,
): T {
  const normalised = normaliseLocationInput(input);
  if (!normalised || normalised === "all") return query;
  if (REMOTE.test(normalised)) return query.or("remote.eq.true,location.ilike.%remote%");
  const resolved = resolveLocationFilter(normalised);
  const clause = resolved.kind === "patterns" ? locationOrClause(resolved.patterns) : null;
  if (clause) return query.or(clause);
  const single = resolved.patterns[0];
  return single ? query.ilike("location", `%${single}%`) : query;
}

/**
 * The same patterns as a row predicate, matched at token boundaries instead of anywhere in the string.
 *
 * The bug this closes (14 Dec, live on the deadline answer and reproducible on the healthy path): the pool clause is
 * `location.ilike.%pattern%`, so a pattern matches inside a longer word. The registry's San Francisco entry carries the
 * alias "sf", and `%sf%` matches "Man**sf**ield" - a Sales Advisor in Mansfield, Massachusetts, served to a reader who
 * filtered San Francisco, on 5 of 5 runs. The alias list is right; matching it as a bare substring is not.
 *
 * A pattern matches when it appears with no letter or digit on either side ("SF, NY, Seattle, Remote" matches "sf";
 * "Mansfield" does not). The SQL clause stays exactly as it is - it is the index-friendly prefilter - and this decides
 * what the reader is actually served.
 *
 * Known limit, deliberately not guessed at: an alias that is itself an ambiguous city name still matches that city
 * anywhere. The registry has no state for a metro alias, so the "oakland" alias matches "Oakland, KY" as well as
 * "Oakland, CA", and nothing in the data can tell them apart. Fixing that needs a state-aware alias list, not a
 * smarter matcher; until then this predicate does not pretend to know.
 */
export function locationMatchesPatterns(locationText: string | null | undefined, patterns: readonly string[]): boolean {
  const text = normaliseLocationInput(locationText);
  if (!text) return false;
  if (patterns.length === 0) return true;
  return patterns.some((pattern) => {
    const p = normaliseLocationInput(pattern);
    if (!p) return false;
    // Escaped, then bounded by "not a letter or digit" on both sides. A hyphen or a comma is a boundary, which is what
    // makes "SF, NY, Seattle, Remote" and "San Francisco, CA" match while "Mansfield" does not.
    //
    // The boundary is Unicode-aware on purpose. With an ASCII class the rule only holds for ASCII neighbours, so "sf"
    // still matched "Sfântu Gheorghe" - the same defect as "Mansfield", reached through a letter the class did not
    // know about. \p{L} and \p{N} are what "not a letter or digit" means, so the rule now means what it says.
    const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^\\p{L}\\p{N}])${escaped}([^\\p{L}\\p{N}]|$)`, "iu").test(text);
  });
}

/**
 * The one place rows are admitted for a location filter.
 *
 * The SQL clause (`location.ilike.%sf%`) is a prefilter, not the answer: it is a substring match, so it also returns
 * rows from other places whose text happens to contain the pattern. Every path that serves rows for a location filter
 * runs its rows through this function before the page is cut, so the pool, the continuation reads, the search route and
 * the browser pool cannot disagree about what "matches San Francisco" means.
 *
 * A row the server explicitly relaxed on the "place" rung is kept: that row is on the page because a filter gave way,
 * which is a decision the ladder made and not a substring accident. The client's own filter carries the same escape
 * (`passesFilter(job, "place", ...)`), and the two have to agree or the relaxation disappears between them.
 */
export function filterRowsByLocation<T extends { location?: string | null; remote?: boolean | null; country_code?: string | null; tierProvenance?: { relaxations?: readonly string[] | null } | null }>(
  rows: readonly T[] | null | undefined,
  input: string | null | undefined,
  countryCode?: string | null
): T[] {
  const all = rows ?? [];
  const normalised = normaliseLocationInput(input);
  if (!normalised || normalised === "all") return [...all];
  return all.filter((row) => locationAdmitsRow(row, input, countryCode));
}

/**
 * One row's verdict for a location filter - the single decision every path asks.
 *
 * It mirrors the pool clause it is paired with, arm for arm. `applyLocationPoolFilter` turns "remote" into
 * `remote.eq.true,location.ilike.%remote%`, so a remote job whose location text names a city is in the pool BY DESIGN.
 * A predicate that only read the text would drop it and quietly turn "remote" into "the word remote appears in the
 * location" - measured on the pinned PostgREST fixture (sourceVisibility.postgrest.test.ts, the row ending ...103: a
 * remote data role whose location reads "Berlin, Germany", remote true), which is a row a "remote" filter must keep.
 */
export function locationAdmitsRow(
  row: { location?: string | null; remote?: boolean | null; country_code?: string | null; comp_masked?: boolean | null; tierProvenance?: { relaxations?: readonly string[] | null } | null } | null | undefined,
  input: string | null | undefined,
  countryCode?: string | null
): boolean {
  const normalised = normaliseLocationInput(input);
  if (!normalised || normalised === "all") return true;
  // A row the paywall masked carries no place at all (owner, 5 Dec: guests and Free get location "" with
  // comp_masked true, blanked in lockedFields.ts:30) even though the server has already answered the reader's place
  // filter for it. Testing the blank field drops every masked row, which is how a city-filtered feed stopped at the
  // unmasked remainder - five cards on /jobs?location=Mumbai while the tail asked for more and threw them all away.
  // Taken on the server's word ONLY when the field is blank: a masked row that still carries a real city is checked
  // below like any other, and an unmasked row with no location is still dropped - nothing was blanked there, so there
  // is nothing to take on trust.
  if (row?.comp_masked === true && !String(row?.location ?? "").trim()) return true;
  const relaxed = row?.tierProvenance?.relaxations;
  if (relaxed && relaxed.includes("place")) return true;
  if (REMOTE.test(normalised) && row?.remote === true) return true;
  if (!locationMatchesFilter(row?.location, input ?? "")) return false;
  return placeIsInRequestedCountry(row, countryCode);
}

/**
 * A place match is a place IN a country (25 Dec 2026).
 *
 * "Kota" is a city in Rajasthan and also the Indonesian word for city, so `location.ilike.%kota%` returns "KOTA
 * BANDUNG, Jawa Barat, id" and "Kota Jakarta Selatan, Indonesia" beside "Kota, Rajasthan, IN" - reproduced live on the
 * public search route, 25 Dec, with the answer presented as a strict match. The substring prefilter is right to return
 * them (it cannot know), and this is the authority that decides.
 *
 * The rule, when the request names a country: a row that STATES a different country is not a match for this place,
 * however its location text reads. A row that states no country is left to the text decision, because a job with no
 * country is a remote job with no country and a country filter serves those for every country - an unknown country is
 * not a mismatch. Nothing here changes what a request without a country does; that case needs its own decision about
 * how an ambiguous city is labelled, and it is not taken here.
 */
function placeIsInRequestedCountry(
  row: { country_code?: string | null } | null | undefined,
  countryCode?: string | null
): boolean {
  const wanted = String(countryCode ?? "").trim().toUpperCase();
  if (!wanted || wanted === "ALL") return true;
  const stated = String(row?.country_code ?? "").trim().toUpperCase();
  if (!stated) return true;
  return stated === wanted;
}

/** The row predicate for a location filter value: the resolver's patterns, matched at token boundaries. */
export function locationMatchesFilter(locationText: string | null | undefined, input: string): boolean {
  const normalised = normaliseLocationInput(input);
  if (!normalised || normalised === "all") return true;
  if (REMOTE.test(normalised)) return /remote|anywhere|worldwide/.test(normaliseLocationInput(locationText));
  return locationMatchesPatterns(locationText, resolveLocationFilter(normalised).patterns);
}
