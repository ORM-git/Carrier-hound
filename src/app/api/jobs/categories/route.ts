import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";
import { countCategories, countCategoriesFromValueCounts } from "@/lib/jobs/categoryTitleFallback";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { createLogger } from "@/lib/observability/logger";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/jobs/categories" } });

/** The database function this route counts with. One round trip, exact by construction. */
const COUNT_FUNCTION = "job_category_counts";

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
 *
 * The numbers are folded through the same spec the feed filters with (categoryFilterSpec), so a chip's count is the
 * size of the set its click returns. Owner report, 12 Dec: the chip said Healthcare 1 and the page returned 25 rows,
 * because the catalog counted the stored value alone while the feed matched the value plus its title terms.
 */
export async function GET(request: Request) {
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

  let counts: CategoryCounts = {};
  let degraded = false;
  let approximate = false;
  let source: "function" | "scan" = "function";

  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    const { data, error } = await admin.rpc(COUNT_FUNCTION, { p_country_code: countryCode, p_job_type: jobType });
    if (error) throw error;
    const rows = (data || []) as Array<{ category: string | null; job_count: number | string | null }>;
    // Counted per stored value by the database, then folded into the chips by the predicate each chip's click applies.
    const stored: CategoryCounts = {};
    for (const row of rows) {
      const id = (row.category || "").trim().toLowerCase() || "other";
      stored[id] = (stored[id] || 0) + (Number(row.job_count) || 0);
    }
    counts = countCategoriesFromValueCounts(stored, Object.keys(stored));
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
        const scanned = await scanRows(getSupabaseAdminClient(cfEnv, false) as any, countryCode, jobType);
        const slugs = Array.from(new Set(scanned.map((row) => (row.category || "").trim().toLowerCase() || "other")));
        counts = countCategories(scanned, slugs);
      } catch (scanErr: any) {
        degraded = true;
        log.error("category scan fallback failed", { error: scanErr?.message || String(scanErr) });
      }
    }
  }

  const body = degraded
    ? { categories: [], degraded, approximate, source }
    : { categories: buildCategoryCatalog(counts), degraded, approximate, source };
  return NextResponse.json(body, { headers: { "cache-control": "public, max-age=300, s-maxage=600" } });
}

/**
 * The fallback: read the filtered rows in pages and count them here. Ordered by id so a page boundary cannot serve a
 * row twice or skip one while the set is being written to, and capped, because an unbounded scan on a cold cache is
 * what made every number slow and short in the first place.
 */
async function scanRows(
  admin: any,
  countryCode: string | null,
  jobType: string | null,
): Promise<Array<{ category: string | null; title: string | null }>> {
  const rows: Array<{ category: string | null; title: string | null }> = [];
  const pageQuery = () => {
    let query = admin
      .from("jobs_public")
      .select("category, title")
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
      const page = (data || []) as Array<{ category: string | null; title: string | null }>;
      for (const row of page) rows.push(row);
      // A short page is the end of the set: everything after it in this batch is empty too.
      if (page.length < PAGE) reachedEnd = true;
    }
  }
  return rows;
}
