/**
 * The guest city read, served from `job_pool` instead of the heap (30 Dec 2026).
 *
 * THE DEFECT THIS ANSWERS. A guest who filters by city waits 6,969 ms and 6,938 ms (measured, two reads, same build) and
 * gets a degraded page. The read sorts ~7,700 rows to take 500, because a nine-branch OR over `location` gives the
 * planner nothing to intersect and the LIMIT bounds a sort rather than a walk.
 *
 * THE SHAPE, after Claude's ruling (30 Dec, via main). NOT an embed. A `jobs!inner` embed made Postgres join all 6,581
 * rows before taking 500 - 27,834 pages against 21,776 for the id read alone - and an estimated count through it read
 * 27,825 pages locally against 1,501 for a count on the pool by itself. So two reads:
 *
 *   1. ids from `job_pool`, sorted by `posted_at` then `job_id`, 500 plus a margin;
 *   2. those rows from `jobs`, ~100 ids a request, with today's own `status`, `is_active` and source rules;
 *   3. restore the first read's order and keep 500.
 *
 * The margin exists because step 2 is allowed to return fewer rows than step 1 asked for: the copy keeps a row whose
 * `is_active` is null, and today's read drops it, so the second read is also the correction. The order is restored from
 * step 1, never from step 2, because `IN (...)` has no order of its own.
 *
 * WHAT THIS DOES NOT DO, deliberately:
 *  - it does not serve a signed-in reader, a search term, or any filter the copy cannot answer (no `source_type`, no
 *    company, no years band, no work model);
 *  - it does not change `dbPaging` and does not read `pageSize + 1`: the measured slow read was on the 500-row ranked
 *    walk, and reading 26 rows would show a different set of jobs. `hasNextPage` keeps coming from the ranked walk, from
 *    the raw rows before any hidden row is dropped;
 *  - it asks for no count at all. `FEED_NO_COUNT_DEFAULT` is true on main, so today's read asks for none either, and
 *    `totalCount` stays null - a smaller number would be read as the real total.
 */

/** How many ids step 1 asks for: the page the ranked walk takes, plus room for the rows step 2 will drop. */
export const POOL_ID_FETCH_SIZE = 500;
export const POOL_ID_FETCH_MARGIN = 100;
/** How many ids one step-2 request carries. */
export const POOL_ID_FETCH_CHUNK = 100;
/**
 * Both pool steps share ONE short limit, not one each. Measured (Claude, via main, 30 Dec): the fallback can hide a slow
 * read - a 1.5s today's-read plus a 3.2s id read made a 5.6s degraded page where the flag off took 1.5s. A pool read that
 * runs out of this budget is a miss and today's read still has its own time.
 */
export const POOL_CITY_BUDGET_MS = 1000;

/**
 * The request parameters the pool read can answer. Everything else refuses the branch, because a parameter it does not
 * understand is a filter or a shape it would silently ignore. `sort` is here only because it is not always a filter:
 * `sort=newest` IS refused, below, because it pages in the database and this branch is the ranked walk.
 */
export const POOL_ALLOWED_PARAMS = new Set(["location", "country_code", "countryCode", "page", "pageSize", "sort"]);

/** The sort values the ranked walk can serve. `newest` is absent on purpose: it pages in the database. */
const POOL_ALLOWED_SORTS = new Set(["", "relevance", "best", "match"]);

/**
 * Whether every parameter on the request is one the pool read can answer, and the sort is not a database page order.
 *
 * Takes the entries, not the names, because `countryCode` and `country_code` are two spellings of one filter and the
 * page sends both (`getLiveJobs`, `service.ts` ~1030): `countryCode` is the reader's effective country and
 * `country_code` is set only when they picked one, so they may legitimately be absent or equal, never different. A
 * request where they disagree is refused rather than answered with one of them.
 */
export function poolCityParamsAllowed(entries: readonly (readonly [string, string])[], sort: string | null | undefined): boolean {
  let camel: string | null = null;
  let snake: string | null = null;
  for (const [name, value] of entries ?? []) {
    if (!POOL_ALLOWED_PARAMS.has(name)) return false;
    if (name === "countryCode") camel = String(value ?? "").trim().toUpperCase();
    if (name === "country_code") snake = String(value ?? "").trim().toUpperCase();
  }
  // The snake-case spelling is REQUIRED, not merely consistent (Claude, via main, 30 Dec). `country_code` is the only
  // spelling the route's strict filter reads, and it is the one the page sets when a reader picked a country; without it
  // today's read falls back to `countryCode` or to the country in the location text and this read has neither, so
  // "Hyderabad, India" with no country gave 25 jobs today and 0 from the pool.
  if (!snake || (camel && camel !== snake)) return false;
  return POOL_ALLOWED_SORTS.has(String(sort ?? "").trim().toLowerCase());
}

/**
 * Step 1's column list. `job_id` and `posted_at` are the sort key and the join key; the two job-function columns are
 * carried because a served row without them labels its card differently, and they are the only narrow columns the card
 * reads that a later step could lose.
 */
export const JOB_POOL_CITY_ID_SELECT = "job_id, posted_at, job_function_category, job_function_section";

/**
 * A place the pool read must not answer, even though it arrives in the city field. "remote" and "work from anywhere" are
 * a different rule from a city: they widen the read instead of narrowing it, and the ladder's `place` rung owns them.
 */
const NOT_A_CITY = /^(remote|work\s+from\s+anywhere|anywhere|worldwide|all|any)$/i;

/**
 * The filters the pool read can answer: the city and the country.
 *
 * The country belongs here (Claude, via main, 30 Dec, correcting an earlier refusal of mine): with a country and a city
 * together, today's read already skips the eligibility prefilter, and `explicitCountryConstraint` spells its clause over
 * `country_code`, `remote` and `location` - all three of which the copy has. The page always sends `country_code` (a
 * reader who picks no country resolves to their own), so refusing it refused the traffic this exists for.
 */
const POOL_ANSWERABLE_FILTERS = new Set(["location", "countryCode", "country_code", "country"]);

export interface JobPoolCityReadOptions {
  /** The service key is what reaches `jobs` and therefore `job_pool`; without it the read stays on `jobs_public`. */
  hasServiceKey: boolean;
  /** A signed-in read ranks differently and the branch is not written for it. */
  isGuest: boolean;
  /** The typed city, exactly as the reader sent it. */
  location: string | null | undefined;
  /** A search term shapes the pool through `description`, which the copy does not hold. */
  hasSearchTerm: boolean;
  /** The names of the filters this request actually carries. */
  activeFilters: readonly string[];
  /** `sort=newest` pages in the database; this branch is the ranked walk and cannot page, so it refuses. */
  isDbPaging: boolean;
  /** A signed-in reader carries saved roles, countries and excluded companies into the query, and the copy has none. */
  hasSignedInReader: boolean;
}

/**
 * Whether this request may be served from the pool. Deliberately strict: every condition here is one the pool cannot
 * answer if it fails, and a read that falls through keeps exactly today's behaviour.
 */
export function canServeCityReadOnPool(o: JobPoolCityReadOptions): boolean {
  if (!o.hasServiceKey) return false;
  if (!o.isGuest) return false;
  if (o.hasSignedInReader) return false;
  if (o.isDbPaging) return false;
  const city = String(o.location ?? "").trim();
  if (!city) return false;
  if (NOT_A_CITY.test(city)) return false;
  if (o.hasSearchTerm) return false;
  return o.activeFilters.every((name) => POOL_ANSWERABLE_FILTERS.has(name));
}

/** Split step 2's ids into requests small enough for one URL. */
export function chunkIds(ids: readonly string[], size = POOL_ID_FETCH_CHUNK): string[][] {
  const out: string[][] = [];
  const step = Math.max(1, size);
  for (let i = 0; i < (ids ?? []).length; i += step) out.push(ids.slice(i, i + step));
  return out;
}

/**
 * Put step 2's rows back in step 1's order, drop the ids that did not come back, and keep the page the walk asked for.
 * A row that step 2 dropped is dropped from the page rather than replaced by a later id, because replacing it would
 * serve a job the ranked walk did not choose for this position.
 */
export function restoreServedOrder(
  ids: readonly string[],
  rows: readonly any[],
  keep = POOL_ID_FETCH_SIZE,
): any[] {
  const byId = new Map<string, any>();
  for (const row of rows ?? []) if (row?.id) byId.set(String(row.id), row);
  const out: any[] = [];
  for (const id of ids ?? []) {
    const row = byId.get(String(id));
    if (row) out.push(row);
    if (out.length >= keep) break;
  }
  return out;
}

/**
 * The two job-function columns the card labels from, taken from the copy only where the fetched row has none. The copy
 * and the row should agree; this is a floor for a drifted copy, not a second source of truth.
 */
export function fillJobFunctionFallback(row: any, poolRow: any): any {
  return {
    ...row,
    job_function_category: row?.job_function_category ?? poolRow?.job_function_category ?? null,
    job_function_section: row?.job_function_section ?? poolRow?.job_function_section ?? null,
  };
}
