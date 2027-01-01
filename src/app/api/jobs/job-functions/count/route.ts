import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import {
  JOB_FUNCTION_CATEGORY_PARAM,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  JOB_FUNCTION_PILL_PARAM,
  JOB_FUNCTION_SECTION_PARAM,
  jobFunctionFilterArgs,
  jobFunctionPillFilterEnabled,
} from "@/lib/jobs/jobFunctionFilterV3";
import {
  FACET_SNAPSHOT_FRESH_MS,
  readFacetSnapshot,
  type FacetSnapshotCount,
} from "@/lib/cache/jobFunctionFacetSnapshot";

export const runtime = "edge";

/**
 * The one number the job function flyout shows: a coarse result count on its Confirm button (owner, 24 Dec 2026).
 *
 * The reference shows no count on any category, section or pill row, and a single count on the confirm. That number
 * has to be about the same set the feed will return, so it counts the same rows the feed reads.
 *
 * THE COUNT IS A ROUTE-SIDE QUERY, NOT A FUNCTION (main, 24 Dec 2026). It used to call
 * `jobs_matching_job_function_count` (20261224e). That function took 20,860ms for a Healthcare count while the
 * identical predicate as a direct query took 25.8ms on `Index Only Scan using jobs_active_facet_covering_idx` - same
 * index, same rows, 800x apart - because an aggregate body cannot be folded into the caller's plan, so it was planned
 * without the parameter values and scanned the same volume for every call (792,213 rows, 80,373 rows and 117,845 rows
 * all took about twenty seconds). That function was still in production on 27 Dec 2026, unused, carrying a
 * `SET statement_timeout TO '900ms'`. Called from SQL that does not bound it (measured: 11,218.8 ms with the caller's
 * timeout at 0); called through PostgREST it does, because PostgREST applies it before the call. It is dropped by
 * 20261227a_drop_orphan_job_function_count_rpc.sql. This route must not call it again: `not-deployed` would then be
 * the permanent answer instead of a deployment-order one.
 *
 * The count is never exact and never approximate-by-guesswork: the query is bounded HERE, on the route, because that
 * is the only bound that protects a reader. A count that cannot answer inside the budget answers `ok:false`, and the
 * control then shows no number at all - a partial or stale figure on a confirm button is worse than a bare one.
 *
 * A PILL pick is counted by `jobs_matching_job_function_pill_count` (20261224h): the join through
 * `job_function_pill_map` is the one predicate a column query cannot express, and a pill is narrow (168-2,553 rows,
 * 0.35-1.01s measured 24 Dec) where the dropped general function's category counts were 20s. A pill count that
 * cannot answer inside the budget answers nothing, same rule as the column count.
 */
const COUNT_BUDGET_MS = 900;

/**
 * THE SNAPSHOT IS TRIED FIRST (25 Dec 2026). Measured live: every call to this route answered
 * `{"ok":false,"error":"timeout"}` with HTTP 200 in ~1.0s, for Healthcare and for Software/Internet/AI alike, so the
 * flyout's Confirm button had no number for any pick and nothing alarmed - the failure is a 200 and the response is
 * `no-store`, so nothing ever warmed either. The cause is the shape, not the load: a COUNT HAS NO LIMIT, so an exact
 * count over a pick always pays the whole read of that pick's rows, and 900ms is below what that costs on this heap.
 *
 * The number Confirm needs already exists, computed once after an ingest run and identical for every reader:
 * `public.job_function_facet_snapshot.rows` is exactly `job_function_facet_counts(null, null)` - category, section,
 * pill, jobs - and the drawer at /api/jobs/job-functions already serves from it. So this route reads the same row and
 * SUMS the rows the pick covers: one primary-key read instead of a scan, no budget race, and no 200-with-ok:false.
 *
 * Two differences from the live count, stated here because a number that is quietly about a different set is the
 * defect this codebase keeps paying for:
 * - STALENESS: the count is as old as the snapshot (12h ceiling below, minutes in practice - the refresh runs after
 *   each ingest). The button is a coarse count by design; the drawer already shows numbers of that age. This holds for
 *   a PILL as much as a category: a pill the snapshot carries is answered from the snapshot too, so it can lag by the
 *   snapshot's age instead of being counted live. `asOf` (and the `age` on the drawer's header) is the only thing on
 *   the wire that says how old the number is - do not read the two branches as equally fresh, and do not drop `asOf`
 *   from a response.
 * - VISIBLE vs ACTIVE: the snapshot counts `is_active` rows, while this route's own query also excludes the hidden
 *   source type (VISIBLE_SOURCE_FILTER). The snapshot figure is therefore the larger of the two by the hidden rows.
 *   That is the right trade for a confirm button and the wrong one for anything that has to reconcile against the feed,
 *   so the response names its source (`source: "snapshot"`, with `asOf`) and the live count stays the fallback.
 */
const SNAPSHOT_READ_BUDGET_MS = 400;

/** The pick's count from the snapshot rows, or null when the snapshot cannot answer for this pick. */
function countFromSnapshotRows(
  rows: FacetSnapshotCount[],
  args: { p_category: string[] | null; p_section: string[] | null; p_pill: string[] | null }
): number | null {
  // Every active job lands in exactly one (category, section, pill) group, so summing the groups the pick covers
  // counts each job once - the same rule the drawer's own tree applies.
  //
  // A PILL pick (25 Dec 2026) matches only the pill's own rows, never the section's null-pill row beside them: a pill is
  // narrower than its section, and summing the section would answer a question the reader did not ask. Five pills exist
  // under two categories each, so a pill asked without a category sums both - that is the honest total for "this pill".
  let total = 0;
  let matched = false;
  for (const row of rows) {
    if (args.p_category?.length && !args.p_category.includes(row.category)) continue;
    if (args.p_section?.length && !args.p_section.includes(row.section)) continue;
    if (args.p_pill?.length) {
      if (!row.pill || !args.p_pill.includes(row.pill)) continue;
    }
    matched = true;
    total += row.jobs;
  }
  return matched ? total : null;
}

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

  // SNAPSHOT FIRST, FOR A PILL AS WELL AS A CATEGORY (25 Dec 2026). The snapshot carries the pill rows - they are part
  // of what job_function_facet_counts(null, null) returns - so a pill's number is the same one primary-key read, and
  // the RPC below stays as the fallback for a pick the snapshot does not carry. Same rule as the column count: a pick
  // the snapshot does not mention is a MISS, never a zero.
  //
  // A pill answered here is AS OLD AS THE SNAPSHOT, not counted live: it can lag by minutes (12h ceiling) where the RPC
  // below would answer now. The response carries `source` and `asOf` for exactly that reason, so a reader can tell the
  // two apart; the pill branch is not the fresher one and must not be assumed to be.
  const supabaseForSnapshot = getSupabaseAdminClient(env);
  if (supabaseForSnapshot) {
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const snapshot = await Promise.race([
        readFacetSnapshot(supabaseForSnapshot),
        new Promise<null>((resolve) => {
          snapshotTimer = setTimeout(() => resolve(null), SNAPSHOT_READ_BUDGET_MS);
        }),
      ]);
      if (snapshot && Date.now() - snapshot.computedAt <= FACET_SNAPSHOT_FRESH_MS) {
        const fromSnapshot = countFromSnapshotRows(snapshot.rows, args);
        if (fromSnapshot !== null) {
          return NextResponse.json(
            {
              ok: true,
              count: fromSnapshot,
              source: "snapshot",
              asOf: snapshot.computedAt ? new Date(snapshot.computedAt).toISOString() : null,
            },
            { headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=60" } }
          );
        }
      }
    } finally {
      if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    }
  }

  // A pill is not a column: its predicate is the EXISTS join through job_function_pill_map, which the route's own
  // column query cannot express, so it gets its own function (20261224h). That function is pill-only and narrow by
  // construction - the general count function was superseded because a CATEGORY count through it took 20,860ms, while
  // a pill is 168-2,553 rows and measured 0.35-1.01s on 24 Dec. Bounded twice: PostgREST applies the function's own 900ms
  // limit, which stops the query in the database, and the race below stops the wait for it. So a pill that needs more than
  // 900ms never gets a number, whatever COUNT_BUDGET_MS says (docs/statement-timeouts.md).
  if (args.p_pill?.length) {
    const supabaseForPill = getSupabaseAdminClient(env);
    if (!supabaseForPill) {
      return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
    }
    let pillTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const raced = await Promise.race([
        Promise.resolve((supabaseForPill as any).rpc("jobs_matching_job_function_pill_count", { p_pill: args.p_pill })),
        new Promise<null>((resolve) => {
          pillTimer = setTimeout(() => resolve(null), COUNT_BUDGET_MS);
        }),
      ]);
      if (raced === null) {
        return NextResponse.json({ ok: false, error: "timeout" }, { status: 200, headers: { "Cache-Control": "no-store" } });
      }
      const pillError = (raced as any)?.error;
      if (pillError) {
        const message = String(pillError?.message || "");
        const missing = String(pillError?.code || "") === "PGRST202" || /could not find the function|does not exist/i.test(message);
        const budgetHit = String(pillError?.code || "") === "57014" || /statement timeout|canceling statement/i.test(message);
        return NextResponse.json(
          { ok: false, error: missing ? "not-deployed" : budgetHit ? "timeout" : "unavailable" },
          { status: 200, headers: { "Cache-Control": "no-store" } }
        );
      }
      const pillCount = Number((raced as any)?.data);
      if (!Number.isFinite(pillCount) || pillCount < 0) {
        return NextResponse.json({ ok: false, error: "unavailable" }, { status: 200, headers: { "Cache-Control": "no-store" } });
      }
      return NextResponse.json(
        { ok: true, count: pillCount },
        { headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=60" } }
      );
    } finally {
      if (pillTimer !== undefined) clearTimeout(pillTimer);
    }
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

  /** The one shape a count answers in, from either source, so the two paths cannot drift. */
  const respondWithCount = async (value: number, extra: Record<string, unknown> = {}) => {
    const payload = { ok: true, count: value, ...extra };
    const response = NextResponse.json(payload, {
      headers: { "Cache-Control": "public, s-maxage=120, stale-while-revalidate=60" },
    });
    if (cache) {
      try {
        await cache.put(
          cacheKey,
          new Response(JSON.stringify(payload), {
            status: 200,
            headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=120" },
          })
        );
      } catch {
        // A count that could not be stored is still a count; the next reader pays for it again.
      }
    }
    return response;
  };

  // The feed's own predicate set: active, visible, and the reader's pick as a plain column predicate. The same shape
  // the feed applies (recommended/route.ts feedSource), so the number is about the rows the feed will return.
  let query: any = (supabase as any)
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .or(VISIBLE_SOURCE_FILTER)
    .eq("status", "active")
    .eq("is_active", true);
  if (args.p_category?.length) query = query.in("job_function_category", args.p_category);
  if (args.p_section?.length) query = query.in("job_function_section", args.p_section);

  let count: number | null = null;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raced = await Promise.race([
      Promise.resolve(query).then((out: any) => out),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), COUNT_BUDGET_MS);
      }),
    ]);
    if (raced === null) {
      timedOut = true;
    } else if (raced?.error) {
      const message = String(raced.error?.message || "");
      const missing = String(raced.error?.code || "") === "PGRST202" || /does not exist/i.test(message);
      const budgetHit = String(raced.error?.code || "") === "57014" || /statement timeout|canceling statement/i.test(message);
      return NextResponse.json(
        { ok: false, error: missing ? "not-deployed" : budgetHit ? "timeout" : "unavailable" },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    } else if (typeof raced?.count === "number") {
      count = raced.count;
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (timedOut) {
    return NextResponse.json({ ok: false, error: "timeout" }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }
  if (count === null || !Number.isFinite(count) || count < 0) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 200, headers: { "Cache-Control": "no-store" } });
  }

  return respondWithCount(count);
}
