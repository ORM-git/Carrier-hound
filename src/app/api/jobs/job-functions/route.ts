import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import {
  JOB_FUNCTION_FACETS_RPC,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
} from "@/lib/jobs/jobFunctionFilterV3";

export const runtime = "edge";

/**
 * Sections and pills for the job function sheet, counted from the same join the feed filters with.
 *
 * One list for both surfaces, built from the data, for the reason the category list already follows: two hand-kept
 * lists drifted once and produced a category a reader could see on a card and not select in the sheet. A section or
 * pill with no jobs behind it is not returned, so no option is a dead end.
 *
 * Shape: [{ category, sections: [{ section, jobs, pills: [{ pill, jobs }] }] }]. A section's jobs is its total,
 * including rows that carry no pill, because most roles have no pill in Jobright's list and the sheet falls back to
 * the section for those.
 *
 * Flag off answers 404 with a reason, so a caller that has not been taught the flag cannot read an empty list as
 * "this taxonomy has nothing in it".
 */
export async function GET(request: Request) {
  const env = (() => {
    try {
      return getRequestContext().env as Record<string, string | undefined>;
    } catch {
      return {} as Record<string, string | undefined>;
    }
  })();

  if (!jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, env))) {
    return NextResponse.json({ ok: false, error: "job function filter is off" }, { status: 404 });
  }

  const url = new URL(request.url);
  const p_category = parseJobFunctionNames(url.searchParams.get("jobFunctionCategory"));
  const p_section = parseJobFunctionNames(url.searchParams.get("jobFunctionSection"));

  // The credentials come from THIS request's context, not from process.env: a Pages secret is not in process.env in
  // the edge runtime, so a bare getSupabaseAdminClient() throws its missing-env error and the route answers 500 before
  // it ever reaches Postgres. Every other route that needs the admin client passes its env in the same way. Found on
  // live, 22 Dec: the flag went on, the endpoint 500'd in 80ms, and the picker fell back to categories-only.
  const supabase = getSupabaseAdminClient(env);
  if (!supabase) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  const { data, error } = await (supabase as any).rpc(JOB_FUNCTION_FACETS_RPC, {
    p_category: p_category.length ? p_category : null,
    p_section: p_section.length ? p_section : null,
  });

  if (error) {
    // A missing function is the deployment order, not a fault: the sheet then shows categories only, which is the
    // behaviour every reader has today.
    const missing = String(error?.code || "") === "PGRST202" || /could not find the function|does not exist/i.test(String(error?.message || ""));
    return NextResponse.json({ ok: false, error: missing ? "not deployed" : "unavailable" }, { status: missing ? 404 : 503 });
  }

  type Row = { category: string | null; section: string | null; pill: string | null; jobs: number | string };
  const byCategory = new Map<string, { category: string; jobs: number; sections: Map<string, { section: string; jobs: number; pills: { pill: string; jobs: number }[] }> }>();
  for (const row of (data ?? []) as Row[]) {
    if (!row.category || !row.section) continue;
    const jobs = Number(row.jobs) || 0;
    let cat = byCategory.get(row.category);
    if (!cat) {
      cat = { category: row.category, jobs: 0, sections: new Map() };
      byCategory.set(row.category, cat);
    }
    let sec = cat.sections.get(row.section);
    if (!sec) {
      sec = { section: row.section, jobs: 0, pills: [] };
      cat.sections.set(row.section, sec);
    }
    if (row.pill) {
      sec.pills.push({ pill: row.pill, jobs });
      sec.pills.sort((a, b) => b.jobs - a.jobs || a.pill.localeCompare(b.pill));
    } else {
      // The null-pill row is the section total; it already includes the pill rows, so it is not added again.
      sec.jobs = Math.max(sec.jobs, jobs);
    }
    cat.jobs += 0;
  }

  const out = [...byCategory.values()]
    .map((cat) => {
      const sections = [...cat.sections.values()].sort((a, b) => b.jobs - a.jobs || a.section.localeCompare(b.section));
      return { category: cat.category, jobs: sections.reduce((sum, s) => sum + s.jobs, 0), sections };
    })
    .sort((a, b) => b.jobs - a.jobs || a.category.localeCompare(b.category));

  return NextResponse.json(
    { ok: true, categories: out },
    { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300" } }
  );
}
