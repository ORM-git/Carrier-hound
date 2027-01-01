/**
 * What shapes the pool cache key, and what does not (26 Dec 2026).
 *
 * The pool read is cached in the edge cache under a name built from the request's parameters, the pool size, the reader's
 * answers and the flags that change the SQL. A parameter that does not change the pool must not change the name, or the
 * entry is rebuilt for a request that would have been served from it.
 *
 * `cb` was the only cache-buster this filter knew, and the probes in this repo bust a cache with `_cb`. So every
 * cache-busted read rebuilt the pool, and the "slow population" measured across 1,240 guest requests was the cache miss
 * the instrument had asked for. Measured on the live endpoint, one vantage, interleaved in the same run:
 *
 *   plain URL            p50 0.598s  (pool cache hit)
 *   &cb=<unique>         p50 0.602s  (hit - the name was filtered)
 *   &_cb=<unique>        p50 1.209s  (miss - the name leaked into the key)
 *
 * The rule is a SHAPE, not a list of names: a parameter that starts with an underscore is not a filter in this codebase
 * (no route reads one - `grep 'searchParams.get("_'` finds none), and an underscore prefix is the usual convention for an
 * internal, non-semantic parameter. A real filter therefore never disappears from the key, which is the risk that matters
 * here: a rule broad enough to swallow `category` or `country` would serve one reader another reader's pool.
 */

/** Paging, the cursor, and the cache-buster names in use. None of them changes the pool query. */
const NON_SHAPING_EXACT = new Set([
  "page",
  "pageSize",
  // A cursor selects a page out of the pool; it never shapes the pool. No cursor reaches the cached read, and every
  // cursor-shaped read runs below the pool write, so none of them can fill this entry either.
  "cursor",
  // Cache-busters. `cb` is the name this filter used to know alone; the rest are the shapes probes and CDNs use.
  "cb",
  "cache",
  "cachebust",
  "cachebuster",
  "cache_buster",
  "cacheBust",
  "nocache",
  "bust",
]);

/** True when a parameter does not change the pool query and must therefore not change its cache name. */
export function isNonShapingPoolParam(name: string): boolean {
  if (NON_SHAPING_EXACT.has(name)) return true;
  return name.startsWith("_");
}

/**
 * The parameter half of the pool cache name: every shaping parameter, sorted, as `k=v&k=v`.
 *
 * Sorted by name-then-value so two requests that set the same filters in a different order share one entry. Values are
 * joined as they arrive; a repeated parameter contributes each of its values.
 */
export function poolParamsSignature(entries: Iterable<[string, string]>): string {
  return Array.from(entries)
    .filter(([name]) => !isNonShapingPoolParam(name))
    .sort(([ka, va], [kb, vb]) => (ka + "\u0000" + va < kb + "\u0000" + vb ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

/**
 * The pool cache name (30 Dec 2026): every part that shapes the pool SQL, and nothing that does not.
 *
 * `isPro` is part of it because the free-text search branch inside `buildPoolQuery` reads it: Pro matches
 * title + company (+ description), Free matches title only. Two readers with the same search term and the same
 * answers therefore build DIFFERENT pool SQL, and a name without the plan served one reader the other's pool.
 *
 * The two directions are not symmetric, which is why this is not a cache-tuning detail:
 *  - a FREE reader reading second received the Pro pool - rows matched on company or description, i.e. an employer
 *    the paid-only rule exists to keep masked, and the rows look ordinary, so nobody would notice;
 *  - a PRO reader reading second received the Free pool - silently losing the description and company matches they
 *    are paying for, intermittently, depending on who read the same search first.
 */
export interface FeedPoolNameInput {
  targetTable: string;
  poolRowCount: number;
  paramsSignature: string;
  answersHash: string;
  countryEqualityFlag: string;
  tierContinuationOn: boolean;
  isEligibilityActive: boolean;
  needsSkillsForExclusion: boolean;
  isPro: boolean;
  /**
   * The country a signed-out request runs under when it names none, "" otherwise. It shapes the pool and is in no other
   * part of the name: a signed-in Free reader with nothing saved sends the same params and the same empty answers.
   */
  guestCountry?: string;
}

/** Deterministic pool cache name. Part order is load-bearing: it is what invalidates old entries. */
export function feedPoolCacheName(i: FeedPoolNameInput): string {
  return `feedpool:v1:${i.targetTable}:${i.poolRowCount}:${i.paramsSignature}:${i.answersHash}`
    + `:${i.countryEqualityFlag}:${i.tierContinuationOn ? 1 : 0}:${i.isEligibilityActive ? 1 : 0}`
    + `:${i.isPro ? "pro" : "free"}`
    + `:${i.needsSkillsForExclusion ? "skills" : "plain"}`
    + (i.guestCountry ? `:guest-${i.guestCountry}` : "");
}
