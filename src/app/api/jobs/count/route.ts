/**
 * GET /api/jobs/count — the exact number of jobs behind the Radar globe drawer's current filters.
 *
 * Why this route exists: the drawer used to ask PostgREST for `count: "exact"` inline, and that count is
 * an index-only scan of the whole active set (490,000-520,000 buffers, 59,000-67,000 heap fetches for
 * 634,000 rows) which measured between 1.4 s and 43 s server-side on 2026-12-11 depending on the filter
 * and the cache state. The page was paying that on every city click. The number is displayed, so it
 * cannot be dropped; it can be shared, and it can be moved off the request path.
 *
 * Behaviour:
 *  - JOB_COUNT_CACHE_ENABLED off (default): compute synchronously and answer, exactly as the drawer
 *    does today. One extra hop, identical numbers, nothing cached. This is the safe default.
 *  - On: fresh entry (<= 120 s) answered from Redis without touching Postgres; stale entry (<= 900 s)
 *    answered from Redis with a refresh started in the background; no entry answered as `n: null`
 *    with the count started in the background, so the drawer shows its city aggregate until the
 *    number exists instead of waiting for it.
 *  - Never blocks a request on a count when the cache is on. Never returns a number it did not get
 *    from Postgres. Never widens a filter: unknown or malformed params are dropped.
 */
import { NextResponse, type NextRequest } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import {
  claimCountCompute,
  countSignature,
  jobCountCacheEnabled,
  readJobCount,
  recordCountMiss,
  writeJobCount,
  type JobCountParams,
} from "@/lib/cache/jobCountCache";
import { computeJobCount, parseCountParams, type CountClient } from "@/lib/jobs/jobCountQuery";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function GET(req: NextRequest) {
  let params: JobCountParams | null = null;
  try {
    params = parseCountParams(new URL(req.url).searchParams);
  } catch {
    params = null;
  }
  if (!params) return json({ n: null, computedAt: null, reason: "no_scope" }, 400);

  const now = Date.now();
  const client = getSupabaseAdmin() as unknown as CountClient;

  if (!jobCountCacheEnabled()) {
    const n = await computeJobCount(params, client);
    return json({ n, computedAt: now, cached: false });
  }

  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.ctx?.waitUntil) waitUntil = ctx.ctx.waitUntil.bind(ctx.ctx);
  } catch {
    /* not on a runtime with waitUntil: fall through, nothing runs in the background */
  }

  const sig = countSignature(params);
  const refresh = async () => {
    if (!(await claimCountCompute(sig))) return;
    const n = await computeJobCount(params as JobCountParams, client);
    if (n === null) return; // a failed count never overwrites a good value
    await writeJobCount(sig, n, params as JobCountParams);
  };

  const read = await readJobCount(sig, now);
  if (read.entry && read.fresh) {
    return json({ n: read.entry.n, computedAt: read.entry.computedAt, ageSeconds: read.ageSeconds, cached: true });
  }
  if (read.entry) {
    if (waitUntil) waitUntil(refresh());
    return json({ n: read.entry.n, computedAt: read.entry.computedAt, ageSeconds: read.ageSeconds, cached: true, stale: true });
  }

  // No usable entry. Learn the filter set, start the count, and answer "not counted" now.
  if (waitUntil) {
    waitUntil(recordCountMiss(sig, params));
    waitUntil(refresh());
    return json({ n: null, computedAt: null, cached: false, pending: true });
  }

  // No background channel at all (a local or non-Workers runtime): compute inline rather than answer
  // null forever. This is the only path that can be slow, and it cannot happen on Cloudflare.
  await recordCountMiss(sig, params);
  await refresh();
  const after = await readJobCount(sig, Date.now());
  return json({ n: after.entry?.n ?? null, computedAt: after.entry?.computedAt ?? null, cached: Boolean(after.entry) });
}
