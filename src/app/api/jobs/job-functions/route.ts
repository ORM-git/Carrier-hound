import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import {
  JOB_FUNCTION_FACETS_RPC,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
} from "@/lib/jobs/jobFunctionFilterV3";
import { FACETS_DEADLINE_MS } from "@/lib/jobs/jobFunctionFacetsDeadline";

export const runtime = "edge";

// The deadline lives in a lib module: a route file may only export the route's own fields, and this failed the
// production build when it was exported from here (22 Dec).

/** Thrown when the facets read outlives FACETS_DEADLINE_MS. */
class FacetsDeadline extends Error {}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  // The timer is armed in the executor and cleared in this function's `finally`, which is the pairing the lifecycle
  // guard recognises. Clearing inside each settle callback looked paired and was not: every branch had to remember, a
  // branch added later would not, and a fast read that settled first still left a live timer behind (22 Dec).
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new FacetsDeadline(`facets read exceeded ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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

  // This deployment ignores `Cache-Control` on a Pages function: measured live 22 Dec, the header this route carries
  // came back cf-cache-status: DYNAMIC on every call, so every reader paid the full 7.8-15.3s scan. The sibling
  // categories route documents the same measurement (categories/route.ts:18-20) and works around it with the Workers
  // cache; this route now does the same, keyed on the request URL. Flag off is answered above, so a cached payload can
  // never outlive the flag.
  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) return hit;
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: read and store as usual.
    }
  }

  // The credentials come from THIS request's context, not from process.env: a Pages secret is not in process.env in
  // the edge runtime, so a bare getSupabaseAdminClient() throws its missing-env error and the route answers 500 before
  // it ever reaches Postgres. Every other route that needs the admin client passes its env in the same way. Found on
  // live, 22 Dec: the flag went on, the endpoint 500'd in 80ms, and the picker fell back to categories-only.
  const supabase = getSupabaseAdminClient(env);
  if (!supabase) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  let data: unknown = null;
  let error: { code?: string; message?: string } | null = null;
  let timedOut = false;
  try {
    const out = await withDeadline(
      Promise.resolve(
        (supabase as any).rpc(JOB_FUNCTION_FACETS_RPC, {
          p_category: p_category.length ? p_category : null,
          p_section: p_section.length ? p_section : null,
        }),
      ),
      FACETS_DEADLINE_MS,
    );
    data = out?.data ?? null;
    error = out?.error ?? null;
  } catch (err: any) {
    if (err instanceof FacetsDeadline) timedOut = true;
    else error = { code: "XX000", message: err?.message || String(err) };
  }

  if (timedOut) {
    // Not cached and not silent: a retry costs the reader two seconds, and the sheet keeps its flat list meanwhile.
    return NextResponse.json({ ok: false, error: "timeout" }, { status: 503, headers: { "Retry-After": "2" } });
  }

  if (error) {
    // A missing function is the deployment order, not a fault: the sheet then shows categories only, which is the
    // behaviour every reader has today.
    const missing = String(error?.code || "") === "PGRST202" || /could not find the function|does not exist/i.test(String(error?.message || ""));
    return NextResponse.json({ ok: false, error: missing ? "not deployed" : "unavailable" }, { status: missing ? 404 : 503 });
  }

  // A filter that matches nothing is not the same answer as "this category has no sections": the RPC's names are the
  // corpus's own ("Healthcare", "Software/Internet/AI"), so a caller that passes a display label ("Engineering &
  // Software") would otherwise read ok:true with an empty tree and show the reader nothing. Fail honestly instead.
  if ((p_category.length || p_section.length) && !((data ?? []) as unknown[]).length) {
    return NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 });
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

  const response = NextResponse.json(
    { ok: true, categories: out },
    { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300" } }
  );

  // A successful read is stored so the next reader in this colo does not pay the scan. A failure never is: a blip must
  // not become the answer for the rest of the TTL.
  if (cache) {
    const store = cache.put(cacheKey, response.clone()).catch(() => {});
    // A store nobody waits on is cancelled when the response ends. Measured on the preview, 22 Dec: from one colo, one
    // cold read in three never populated the cache - same URL, same TTL - so a reader who arrived next paid the full scan
    // again. `waitUntil` is the right place for the write when the platform hands us one; when it does not (Pages often
    // has no request context), the response has to carry the write to completion instead of firing it and forgetting.
    let handedOff = false;
    try {
      const ctx = getRequestContext() as any;
      if (typeof ctx?.ctx?.waitUntil === "function") {
        ctx.ctx.waitUntil(store);
        handedOff = true;
      }
    } catch {
      // No request context (tests, or a prerender): the write is awaited below.
    }
    if (!handedOff) await store;
  }

  return response;
}
