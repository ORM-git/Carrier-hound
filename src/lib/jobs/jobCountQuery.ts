/**
 * The one place an exact job count is built for the Radar globe drawer.
 *
 * Shared by the count route and the warm script so a cached number and a fresh one cannot disagree:
 * both call computeJobCount() with the same params and the same predicate.
 *
 * The predicate mirrors JobRadarGlobe.fetchCityJobs exactly (same table, same filters, same order of
 * application). If that query changes, this file changes with it; the parity test in
 * src/lib/jobs/__tests__/jobCountQuery.test.ts asserts the built query string for a matrix of params.
 *
 * The count is identity-independent: the view's row predicate never mentions the viewer, so this
 * deliberately uses one client for everyone and does not thread a user through.
 */
import type { JobCountParams } from "@/lib/cache/jobCountCache";

const VISIBLE_SOURCE_FILTER = "source_type.is.null,source_type.neq.jobspy";

/** Same sanitiser the globe applies to a category, applied to every free-text value here. */
export function sanitizeCountValue(v: string): string {
  return v.replace(/[%_(),"'`;\\$*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

export interface CountQueryLike {
  or(filter: string): CountQueryLike;
  eq(column: string, value: unknown): CountQueryLike;
  ilike(column: string, pattern: string): CountQueryLike;
}

export type CountResult = { count: number | null; error: unknown };
/** A PostgREST filter builder: chainable, and awaitable to the count result. */
export type CountBuilder = CountQueryLike & PromiseLike<CountResult>;

/**
 * Applies the globe drawer's filters to a query builder. Exported separately from computeJobCount so
 * the test can assert the filter string without a database.
 */
export function applyGlobeCountFilters<T extends CountQueryLike>(query: T, params: JobCountParams): T {
  let q: CountQueryLike = query.or(VISIBLE_SOURCE_FILTER).eq("status", "active");

  if (params.worldwide) {
    q = q.or("remote_scope.eq.worldwide,location.ilike.%remote%");
  } else if (params.city) {
    q = q.ilike("location", `%${sanitizeCountValue(params.city)}%`);
  }

  if (params.country) q = q.eq("country_code", params.country.toUpperCase());

  if (params.category) {
    const cleanCat = sanitizeCountValue(params.category);
    if (cleanCat) q = q.or(`category.ilike.%${cleanCat}%,title.ilike.%${cleanCat}%`);
  }

  if (params.remote) {
    q = q.or("remote_scope.eq.worldwide,remote_scope.eq.remote,location.ilike.%remote%");
  }

  if (params.internship) {
    q = q.or(
      "job_type.eq.internship,title.ilike.%internship%,title.ilike.%internships%,title.ilike.% intern %,title.ilike.intern %,title.ilike.% intern,title.ilike.%-intern%,title.ilike.%(intern)%,title.ilike.%co-op%,title.ilike.%coop%"
    );
  }

  if (params.verified) q = q.eq("verified", true);

  return q as T;
}

export interface CountClient {
  from(table: string): { select(columns: string, opts: { count: "exact"; head: true }): CountBuilder };
}

/**
 * Runs the count. Returns null on any error: a null count is "not counted", which every caller already
 * renders as unknown, and it is never written over a good cached value.
 */
export async function computeJobCount(params: JobCountParams, client: CountClient): Promise<number | null> {
  try {
    const base = client.from("jobs_public").select("id", { count: "exact", head: true });
    const { count, error } = await applyGlobeCountFilters(base, params);
    if (error) return null;
    return typeof count === "number" && Number.isFinite(count) ? count : null;
  } catch {
    return null;
  }
}

/** Parses the count route's query string. Unknown or malformed values are ignored, never widened. */
export function parseCountParams(searchParams: URLSearchParams): JobCountParams | null {
  const city = searchParams.get("city");
  const country = searchParams.get("country");
  const category = searchParams.get("category");
  const worldwide = searchParams.get("worldwide") === "1";
  const params: JobCountParams = {
    city: city ? sanitizeCountValue(city) : undefined,
    worldwide: worldwide || undefined,
    country: country && /^[A-Za-z]{2}$/.test(country.trim()) ? country.trim().toUpperCase() : undefined,
    category: category && category !== "all" ? sanitizeCountValue(category) : undefined,
    remote: searchParams.get("remote") === "1" || undefined,
    internship: searchParams.get("internship") === "1" || undefined,
    verified: searchParams.get("verified") === "1" || undefined,
  };
  // A drawer with neither a city nor the worldwide flag has no scope; refuse rather than count the world.
  if (!params.city && !params.worldwide) return null;
  return params;
}
