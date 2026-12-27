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
