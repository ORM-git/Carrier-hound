import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

/** Rows read when the database cannot group for us. Well above the filtered set a reader ever asks for. */
const SCAN_LIMIT = 60_000;

/**
 * Rows per request. This is PostgREST's own cap, and it is the whole bug this scan has to respect: asking for
 * 60,000 rows in one request returns the first 1,000 and no error, so the counts described 1,000 rows while the
 * list claimed to describe 60,000 (owner report, 12 Dec: two categories on live, one of them empty). Paging with
 * `range` is the only way to read the set without a database function, which is DDL and the owner's to run.
 */
const PAGE = 1000;
/** Pages fetched together: the scan is one round trip per page, so a handful in flight keeps it to well under a second. */
const BATCH = 6;

/**
 * The category list both surfaces read, counted from the data under the reader's own filters.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none was Data, while the feed's top card was
 * tagged Data; the phone panel had a different 18. One list, built from the data, is what stops the two drifting
 * again - and a category with no jobs behind it never appears, so no option is a dead end.
 *
 * Counted here rather than behind a database function on purpose: a function is DDL, DDL is the owner's to run, and
 * the list must not wait on him. `supabase/migrations/20261212a_jobs_category_counts.sql` stays as the optimisation
 * for when this group-by is measured too slow.
 *
 * `?countryCode=IN&jobType=full-time` narrows the counts the same way the feed narrows its rows.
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

  let counts: Record<string, number> = {};
  let degraded = false;
  let approximate = false;
  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    // A fresh builder per page: a PostgREST builder is single-use, and each page re-applies the same filters.
    const pageQuery = () => {
      let query = admin
        .from("jobs_public")
        .select("category")
        .or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active");
      if (countryCode && countryCode.toLowerCase() !== "all") query = query.eq("country_code", countryCode.toUpperCase());
      if (jobType && jobType.toLowerCase() !== "all") query = query.eq("job_type", jobType);
      return query;
    };

    const tally = (rows: Array<{ category: string | null }>) => {
      for (const row of rows) {
        const id = (row.category || "").trim().toLowerCase() || "other";
        counts[id] = (counts[id] || 0) + 1;
      }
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
        tally(rows);
        // A short page is the end of the set: everything after it in this batch is empty too.
        if (rows.length < PAGE) reachedEnd = true;
      }
    }
    // A truncated scan is a floor, not a count: say so rather than presenting it as the whole corpus.
    approximate = !reachedEnd;
  } catch (err) {
    // No count is a reason to offer no category at all, never a reason to show a hand-kept list that may not match
    // the data. The flag lets the surface stay quiet instead of pretending.
    degraded = true;
    console.warn("category counts unavailable", err);
  }

  const body = degraded
    ? { categories: [], degraded, approximate }
    : { categories: buildCategoryCatalog(counts), degraded, approximate };
  return NextResponse.json(body, { headers: { "cache-control": "public, max-age=300, s-maxage=600" } });
}
