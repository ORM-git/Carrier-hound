import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getRuntimeEnv, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { buildCategoryCatalog } from "@/lib/jobs/categoryCatalog";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

/**
 * The category list both surfaces read, counted by the database under the reader's own filters.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none was Data, while the feed's top card was
 * tagged Data; the phone panel had a different 18. One list, built from the data, is what stops the two drifting
 * again - and a category with no jobs behind it never appears, so no option is a dead end.
 *
 * `?countryCode=IN&jobType=full-time` narrows the counts the same way the feed narrows its rows. With no filters the
 * list describes the whole corpus.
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
  try {
    const admin = getSupabaseAdminClient(cfEnv, false) as any;
    const { data, error } = await admin.rpc("jobs_category_counts", {
      p_country_code: countryCode || null,
      p_job_type: jobType || null,
    });
    if (error) throw error;
    for (const row of (data || []) as Array<{ category: string | null; n: number | string }>) {
      const id = (row.category || "").trim().toLowerCase();
      if (!id) continue;
      counts[id] = Number(row.n) || 0;
    }
  } catch (err) {
    // A missing function (a deploy ahead of its migration) is not a reason to show a hand-kept list that may not
    // match the data: the surface falls back to no category options and says nothing false.
    degraded = true;
    console.warn("jobs_category_counts unavailable", err);
  }

  return NextResponse.json(
    { categories: degraded ? [] : buildCategoryCatalog(counts), degraded },
    { headers: { "cache-control": "public, max-age=300, s-maxage=600" } },
  );
}
