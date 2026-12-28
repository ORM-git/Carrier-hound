import { NextResponse } from "next/server";
import { readCategoryCountSnapshot } from "@/lib/cache/categoryCountSnapshot";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { createLogger } from "@/lib/observability/logger";
import { serverTimingHeaders, startTiming } from "@/lib/observability/serverTiming";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/jobs/categories" } });

/** The database function this route counts with. One round trip, exact by construction. */
const COUNT_FUNCTION = "job_category_counts";

/**
 * The edge cache stores one filter combination's answer, because the response header alone does nothing on this
 * deployment: measured live 12 Dec, a response carrying s-maxage=600 came back cf-cache-status: DYNAMIC on every
 * call, cold 0.85s and warm 0.82s. The stored entry follows the route's own Cache-Control below, so the cache
 * lifetime stays whatever that header says and is not duplicated here.
 */

/**
 * Rows read when the function is missing and the route has to fall back to scanning. A scan can only ever be a
 * floor, so it is never presented as a count: the fallback path always answers approximate.
 */
const SCAN_LIMIT = 60_000;

/** PostgREST's own response cap. The fallback has to page around it; asking for everything returns the first 1,000. */
const PAGE = 1000;
/** Pages fetched together in the fallback, so the scan is not one round trip per thousand rows. */
const BATCH = 6;

type CategoryCounts = Record<string, number>;

/** PostgREST says this when the function is not in the schema yet. */
function isMissingFunction(err: any): boolean {
  const code = err?.code || err?.details?.code;
  const message = String(err?.message || err?.details || "");
  return code === "PGRST202" || /could not find the function|function .* does not exist/i.test(message);
}

/**
 * The category list both surfaces read, counted from the data under the reader's own filters.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none was Data, while the feed's top card was
 * tagged Data; the phone panel had a different 18. One list, built from the data, is what stops the two drifting
 * again - and a category with no jobs behind it never appears, so no option is a dead end.
 *
 * Counted in the database. The first version of this route asked PostgREST for 60,000 rows in one request and
 * counted them in the route; PostgREST caps a response at 1,000 rows without an error, so live answered with two
 * categories while the corpus held many more (QA, 12 Dec). Paging the scan fixed the truncation and still read
 * 60,000 rows across 60 requests on every cold load, against a corpus around 400,000, so every number stayed a
 * floor. The shape is now one group-by in the database: `job_category_counts(p_country_code, p_job_type)` returns
 * (category, job_count, total_jobs), exact, in a single round trip.
 *
 * `?countryCode=IN&jobType=full-time` narrows the counts the same way the feed narrows its rows.
 */
export async function GET(request: Request) {
  // `app` is the whole handler and `db` the count read (or the scan fallback) inside it (15 Dec).
  const total = startTiming();
  const dbTimer = startTiming();
  let dbMs = 0;
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  const url = new URL(request.url);
  const rawCountry = (url.searchParams.get("countryCode") || "").trim();
  const rawJobType = (url.searchParams.get("jobType") || "").trim();
  const countryCode = rawCountry && rawCountry.toLowerCase() !== "all" ? rawCountry.toUpperCase() : null;
  const jobType = rawJobType && rawJobType.toLowerCase() !== "all" ? rawJobType : null;

  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        // A hit says so (22 Dec): a cache that is asked and never answers looks identical to one that is never asked.
        const served = new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
        served.headers.set("x-cm-cache-store", "hit");
        return served;
      }
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: count and store as usual.
    }
  }

  let counts: CategoryCounts = {};
  let degraded = false;
  let approximate = false;
  let source: "snapshot" | "function" | "scan" = "function";

  const tally = (rows: Array<{ category: string | null; job_count: number | string | null }>): CategoryCounts => {
    const out: CategoryCounts = {};
    for (const row of rows) {
      const id = (row.category || "").trim().toLowerCase() || "other";
      out[id] = (out[id] || 0) + (Number(row.job_count) || 0);
    }
    return out;
  };

  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    // The stored counts first (28 Dec 2026). `p_country_code is null` - the pair the drawer opens with - is the case
    // `idx_jobs_active_country_category` cannot serve, so it is a full scan over the corpus by construction, and the
    // most common request is the slowest one. The counts are derived and reader-independent, so they are computed once
    // and stored; the RPC below stays as the answer whenever the row is absent, unreadable or stale.
    const snapshot = await readCategoryCountSnapshot(admin, countryCode, jobType);
    if (snapshot) {
      source = "snapshot";
      counts = tally(snapshot.rows);
    } else {
      const { data, error } = await admin.rpc(COUNT_FUNCTION, { p_country_code: countryCode, p_job_type: jobType });
      if (error) throw error;
      counts = tally((data || []) as Array<{ category: string | null; job_count: number | string | null }>);
    }
  } catch (err: any) {
    if (!isMissingFunction(err)) {
      // No count is a reason to offer no category at all, never a reason to show a hand-kept list that may not match
      // the data. The flag lets the surface stay quiet instead of pretending.
      degraded = true;
      log.error("category counts unavailable", { error: err?.message || String(err) });
    } else {
      // Loud, never silent: a missing function is a deployment fault, and the fallback is marked as a floor.
      log.error(`${COUNT_FUNCTION}() is missing; falling back to a paged scan, whose counts are a floor`, {
        hint: "apply supabase/migrations/20261212a_jobs_category_counts.sql",
      });
      source = "scan";
      approximate = true;
      try {
        counts = await scanCounts(getSupabaseAdminClient(cfEnv, false) as any, countryCode, jobType);
      } catch (scanErr: any) {
        degraded = true;
        log.error("category scan fallback failed", { error: scanErr?.message || String(scanErr) });
      }
    }
  }

  dbMs = dbTimer();
  const body = degraded
    ? { categories: [], degraded, approximate, source }
    : { categories: buildCategoryCatalog(counts), degraded, approximate, source };
  const response = NextResponse.json(body, {
    headers: serverTimingHeaders(
      { app: total(), db: dbMs },
      { "cache-control": "public, max-age=300, s-maxage=600" },
    ),
  });
  // Which answer this was (28 Dec 2026). Without it, a snapshot that is never written and a snapshot that is always
  // stale both look exactly like the RPC path working - the same "a cache that is asked and never answers" problem the
  // `x-cm-cache-store` header above exists for.
  const priorTiming = response.headers.get("Server-Timing");
  response.headers.set(
    "Server-Timing",
    `${priorTiming ? `${priorTiming}, ` : ""}counts;dur=${Math.round(dbMs)};desc="${source}"`,
  );

  // A failed read is never stored: a blip must not be served for the rest of the TTL.
  if (cache && !degraded) {
    // Awaited and reported, for the same two measured reasons as the facets route (22 Dec): a write nobody waits on is
    // cancelled when the response ends, and `cache.put` resolves to undefined whether or not it stored - so a refusal
    // that is caught and dropped reads as healthy. This answer says what happened instead.
    const storeStarted = Date.now();
    let outcome = "stored";
    try {
      await cache.put(cacheKey, response.clone());
    } catch (err: any) {
      const status = err?.status ?? err?.code ?? "error";
      const message = String(err?.message ?? err).replace(/"/g, "'").slice(0, 80);
      outcome = `refused:${status}:${message}`;
      log.error("categories cache store refused", { outcome, key: cacheKey.url });
    }
    response.headers.set("x-cm-cache-store", outcome);
    const prior = response.headers.get("Server-Timing");
    response.headers.set(
      "Server-Timing",
      `${prior ? `${prior}, ` : ""}cachestore;dur=${Date.now() - storeStarted};desc="${outcome.replace(/"/g, "'")}"`,
    );
  }
  return response;
}

/**
 * The fallback: read the filtered rows in pages and count them here. Ordered by id so a page boundary cannot serve a
 * row twice or skip one while the set is being written to, and capped, because an unbounded scan on a cold cache is
 * what made every number slow and short in the first place.
 */
async function scanCounts(admin: any, countryCode: string | null, jobType: string | null): Promise<CategoryCounts> {
  const counts: CategoryCounts = {};
  const pageQuery = () => {
    let query = admin
      .from("jobs_public")
      .select("category")
      .or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active")
      .order("id", { ascending: true });
    if (countryCode) query = query.eq("country_code", countryCode);
    if (jobType) query = query.eq("job_type", jobType);
    return query;
  };

  let reachedEnd = false;
  for (let start = 0; start < SCAN_LIMIT && !reachedEnd; start += PAGE * BATCH) {
    const ranges: Array<[number, number]> = [];
    for (let i = 0; i < BATCH; i++) {
      const from = start + i * PAGE;
      if (from >= SCAN_LIMIT) break;
      ranges.push([from, Math.min(from + PAGE - 1, SCAN_LIMIT - 1)]);
    }
    const pages = await Promise.all(ranges.map(([from, to]) => pageQuery().range(from, to)));
    for (const { data, error } of pages) {
      if (error) throw error;
      const rows = (data || []) as Array<{ category: string | null }>;
      for (const row of rows) {
        const id = (row.category || "").trim().toLowerCase() || "other";
        counts[id] = (counts[id] || 0) + 1;
      }
      // A short page is the end of the set: everything after it in this batch is empty too.
      if (rows.length < PAGE) reachedEnd = true;
    }
  }
  return counts;
}
