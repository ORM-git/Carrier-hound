import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

/** PostgREST returns at most 1000 rows per response whatever limit is asked for, so the scan reads in pages this big. */
const PAGE = 1000;

/**
 * Pages a cold request will pay for before it stops and says the counts are a floor: 4000 rows.
 *
 * The corpus is far past this, so an unfiltered cold call is truncated by design - a reader waits a few seconds at
 * most, and `approximate` says so. Being exact here needs the grouped count in the database; until that is applied,
 * honest and quick beats exact and slow.
 */
const MAX_PAGES = 4;

/** How long the edge cache keeps one filter combination's answer. */
const CACHE_TTL_SECONDS = 1800;

/**
 * The category list both surfaces read, counted from the data under the reader's own filters.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none was Data, while the feed's top card was
 * tagged Data; the phone panel had a different 18. One list, built from the data, is what stops the two drifting
 * again - and a category with no jobs behind it never appears, so no option is a dead end.
 *
 * Counted by the database when `public.jobs_category_counts` is there
 * (supabase/migrations/20261212a_jobs_category_counts.sql), because PostgREST caps a response at 1000 rows whatever
 * limit is asked for and the corpus is far past that: the route cannot count it in one read. While that function is
 * not applied the route counts for itself, page by page, which is correct but grows with the corpus.
 *
 * `?countryCode=IN&jobType=full-time` narrows the counts the same way the feed narrows its rows.
 *
 * Cached in the edge cache for half an hour. The response headers alone do not do it: live 12 Dec, a response
 * carrying `s-maxage=600` still came back `cf-cache-status: DYNAMIC`, so the route stores the response itself. A
 * category only appears when a new kind of job is ingested, which is rare; a failed read is never stored, so a blip
 * cannot be served for the rest of the TTL.
 */
export async function GET(request: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  const url = new URL(request.url);
  const countryCode = (url.searchParams.get("countryCode") || "").trim();
  const jobType = (url.searchParams.get("jobType") || "").trim();

  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: count and store as usual.
    }
  }

  let counts: Record<string, number> = {};
  let degraded = false;
  let approximate = false;
  const tally = (rows: Array<{ category: string | null; n?: number | null }>) => {
    for (const row of rows) {
      const id = (row.category || "").trim().toLowerCase() || "other";
      counts[id] = (counts[id] || 0) + (row.n === undefined ? 1 : Number(row.n) || 0);
    }
  };
  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    const country = countryCode && countryCode.toLowerCase() !== "all" ? countryCode.toUpperCase() : null;
    const type = jobType && jobType.toLowerCase() !== "all" ? jobType : null;

    // The exact count, grouped by the database (supabase/migrations/20261212a_jobs_category_counts.sql). One small
    // response, so the 1000-row cap below cannot truncate it.
    let grouped = false;
    try {
      const { data, error } = await admin.rpc("jobs_category_counts", { p_country_code: country, p_job_type: type });
      if (!error) {
        tally((data || []) as Array<{ category: string | null; n: number }>);
        grouped = true;
      }
    } catch {
      grouped = false;
    }

    if (!grouped) {
      // Fallback while the function is not applied yet: count in the route. PostgREST caps a response at 1000 rows
      // whatever limit is asked for, so a single read of the whole corpus answered 1000 rows of one category - the
      // unfiltered call returned {ai: 1000, other: 0}, two options on the desktop Category panel, live 12 Dec.
      // Read page by page until a short page or the scan budget.
      let read = 0;
      let pages = 0;
      let exhausted = false;
      while (pages < MAX_PAGES) {
        let query = admin
          .from("jobs_public")
          .select("category")
          .or(VISIBLE_SOURCE_FILTER)
          .eq("is_active", true)
          .eq("status", "active");
        if (country) query = query.eq("country_code", country);
        if (type) query = query.eq("job_type", type);
        const { data, error } = await query.range(read, read + PAGE - 1);
        if (error) throw error;
        const rows = (data || []) as Array<{ category: string | null }>;
        tally(rows);
        read += rows.length;
        pages += 1;
        if (rows.length < PAGE) {
          exhausted = true;
          break;
        }
      }
      // A truncated scan is a floor, not a count: say so rather than presenting it as the whole corpus. This is the
      // flag that was wrong before - the route read 1000 of a far larger set and reported approximate:false.
      approximate = !exhausted;
    }
  } catch (err) {
    // No count is a reason to offer no category at all, never a reason to show a hand-kept list that may not match
    // the data. The flag lets the surface stay quiet instead of pretending.
    degraded = true;
    console.warn("category counts unavailable", err);
  }

  const body = degraded
    ? { categories: [], degraded, approximate }
    : { categories: buildCategoryCatalog(counts), degraded, approximate };
  const response = NextResponse.json(body, {
    headers: { "cache-control": `public, max-age=60, s-maxage=${CACHE_TTL_SECONDS}, stale-while-revalidate=86400` },
  });
  if (cache && !degraded) {
    const store = cache.put(cacheKey, response.clone()).catch(() => {});
    try {
      const ctx = getRequestContext();
      if (typeof ctx?.ctx?.waitUntil === "function") ctx.ctx.waitUntil(store);
    } catch {
      // No request context (tests, or a prerender): the store still runs, it just is not waited on.
    }
  }
  return response;
}
