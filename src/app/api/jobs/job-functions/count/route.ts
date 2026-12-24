import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import {
  JOB_FUNCTION_CATEGORY_PARAM,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  JOB_FUNCTION_PILL_PARAM,
  JOB_FUNCTION_SECTION_PARAM,
  jobFunctionFilterArgs,
  jobFunctionPillFilterEnabled,
} from "@/lib/jobs/jobFunctionFilterV3";

export const runtime = "edge";

/**
 * The one number the job function flyout shows: a coarse result count on its Confirm button (owner, 24 Dec 2026).
 *
 * The reference shows no count on any category, section or pill row, and a single count on the confirm. That number
 * has to be about the same set the feed will return, so it is counted through the SAME relation the feed reads
 * (`jobs_matching_job_function_count`, 20261224d) rather than from the sheet's facet snapshot, which is a different
 * number computed at a different time for a different purpose.
 *
 * The count is never exact and never approximate-by-guesswork: the RPC carries a 900ms statement timeout, and a
 * count that cannot answer inside it answers `ok:false`. The control then shows no number at all, which is the
 * honest state - a partial or stale figure on a confirm button is worse than a bare one.
 */
const COUNT_RPC = "jobs_matching_job_function_count";

export async function GET(request: Request) {
  const env = (() => {
    try {
      return getRequestContext().env as Record<string, string | undefined>;
    } catch {
      return {} as Record<string, string | undefined>;
    }
  })();

  // Flag off is answered before anything else: a caller that has not been taught the flag must not read a number
  // from a surface that is not shipping.
  if (!jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, env))) {
    return NextResponse.json({ ok: false, error: "job function filter is off" }, { status: 404 });
  }

  const url = new URL(request.url);
  const args = jobFunctionFilterArgs({
    category: url.searchParams.get(JOB_FUNCTION_CATEGORY_PARAM),
    section: url.searchParams.get(JOB_FUNCTION_SECTION_PARAM),
    pill: url.searchParams.get(JOB_FUNCTION_PILL_PARAM),
  });

  // No filter chosen is not zero results: it is the whole feed, and the flyout shows no number until something is
  // picked. Saying "0" here would be a lie the reader could act on.
  if (!args) {
    return NextResponse.json({ ok: true, count: null, reason: "no-filter" }, { headers: { "Cache-Control": "no-store" } });
  }

  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const served = new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
        served.headers.set("x-cm-cache-store", "hit");
        return served;
      }
    } catch {
      // A cache that cannot be read is not a reason to answer nothing.
    }
  }

  const supabase = getSupabaseAdminClient(env);
  if (!supabase) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  let data: unknown = null;
  let error: { code?: string; message?: string } | null = null;
  try {
    const out = await Promise.resolve((supabase as any).rpc(COUNT_RPC, args));
    data = out?.data ?? null;
    error = out?.error ?? null;
  } catch (err: any) {
    error = { code: "XX000", message: err?.message || String(err) };
  }

  if (error) {
    const message = String(error?.message || "");
    // The RPC not being deployed yet is the deployment order, not a fault: the flyout then shows a bare Confirm.
    const missing = String(error?.code || "") === "PGRST202" || /could not find the function|does not exist/i.test(message);
    // 57014 is the function's own statement_timeout firing. Same answer as missing: no number.
    const timedOut = String(error?.code || "") === "57014" || /statement timeout|canceling statement/i.test(message);
    return NextResponse.json(
      { ok: false, error: missing ? "not-deployed" : timedOut ? "timeout" : "unavailable" },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }

  const count = typeof data === "number" ? data : Number(data);
  if (!Number.isFinite(count) || count < 0) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }

  const response = NextResponse.json(
    { ok: true, count },
    { headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=60" } }
  );
  if (cache) {
    try {
      await cache.put(
        cacheKey,
        new Response(JSON.stringify({ ok: true, count }), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=120" },
        })
      );
    } catch {
      // A count that could not be stored is still a count; the next reader pays for it again.
    }
  }
  return response;
}
