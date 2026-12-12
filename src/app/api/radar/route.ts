import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { reportRequestErrorToSentry } from '@/lib/monitoring/sentryErrorReporter';

import { createLogger } from "@/lib/observability/logger";
import { singleFlight } from "@/lib/cache/singleFlight";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { radarJsonResponse } from "@/lib/api/radarResponse";
import { buildRadarPayload, RadarAggregateIncompleteError } from "@/lib/jobs/radarAggregate";
import { readRadarCacheRow, writeRadarCacheRow, RADAR_ROW_FRESH_MS } from "@/lib/cache/radarAggregateRow";

const baseLog = createLogger({ context: { route: "/api/radar" } });

export const runtime = 'edge';

// In-memory cache for ultra-fast responses (5-minute TTL)
interface CachedRadarData {
  payload: any;
  cachedAt: number;
}

let memoryCache: CachedRadarData | null = null;
// A cold rebuild is allowed this long inside one request before the client is asked to retry.
const RADAR_BUILD_BUDGET_MS = 12_000;
// ...and no more than this many keyset pages inside one request. The read is ~406 pages for 405k active jobs, so a
// cold request cannot finish it inline; at ~80ms a page this budget is about 9.6s, inside the 12s wall clock with
// room for the payload build and the row write. Hitting it is not a failure: the request defers the full rebuild
// (unbounded, after the response) and serves the stored row, exactly like the wall-clock timeout does. It exists so
// a cold isolate stops queueing database pages it is about to abandon, instead of racing the clock with them.
const RADAR_INLINE_PAGE_BUDGET = 120;
const STALE_REBUILD_COOLDOWN_MS = 60_000;
let lastStaleRebuildAt = 0;
// Cold-miss guard (RADAR_MISS_BUILD_COOLDOWN_ENABLED, default off). singleFlight is a per-call pass-through, so with
// no stored row every request starts its own full aggregate read. When on, one isolate starts at most one such build
// a minute; the other requests get the same 503 warming answer at once instead of piling on the database.
const MISS_BUILD_COOLDOWN_MS = 60_000;
let lastMissBuildAt = 0;

/** Let a rebuild finish after the response (Cloudflare waitUntil). Never throws and never reaches the client. */
async function deferRebuild(task: Promise<unknown>, req: Request): Promise<void> {
  const run = task.catch((err) => reportRequestErrorToSentry(req, err));
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext();
    if (ctx?.ctx?.waitUntil) ctx.ctx.waitUntil(run);
  } catch {}
}
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

async function computeRadarPayload(supabase: any, now: number, options: { maxPages?: number } = {}): Promise<any> {
  const payload = await buildRadarPayload(supabase, options);
  memoryCache = {
    payload,
    cachedAt: now,
  };
  return payload;
}

export async function GET(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const now = Date.now();

  // Return in-memory cached aggregate if fresh
  if (memoryCache && now - memoryCache.cachedAt < CACHE_TTL_MS) {
    return radarJsonResponse(req, memoryCache.payload, {
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      'X-Cache': 'HIT',
    });
  }

  // Shared edge cache (best effort): a cold isolate reuses a recent aggregate instead of re-reading ~78k rows.
  let edgeKey: Request | null = null;
  try {
    edgeKey = edgeCacheKey(req.url, "radar:aggregate:v1");
  } catch {}
  if (edgeKey) {
    const shared = await readEdgePayload<any>(edgeKey);
    if (shared && typeof shared === "object" && shared.header) {
      memoryCache = { payload: shared, cachedAt: now };
      return radarJsonResponse(req, shared, {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        'X-Cache': 'EDGE-HIT',
      });
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !serviceKey) {
    return NextResponse.json({ error: 'Supabase credentials not configured' }, { status: 500 });
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  const hasServiceRole = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const publicHeaders = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' };

  // Rebuild the aggregate and refresh the stored row. Used inline on a miss and in the background on a stale row.
  const rebuild = (options: { maxPages?: number } = {}) =>
    singleFlight("radar:aggregate", async () => {
      const fresh = await computeRadarPayload(supabase, Date.now(), options);
      if (hasServiceRole) await writeRadarCacheRow(supabase, fresh);
      return fresh;
    });

  try {
    // Stored aggregate (one small row). Fresh: serve it. Stale: serve it now and rebuild after the response.
    const row = hasServiceRole ? await readRadarCacheRow(supabase) : null;
    if (row) {
      memoryCache = { payload: row.payload, cachedAt: row.computedAt };
      const stale = now - row.computedAt >= RADAR_ROW_FRESH_MS;
      if (edgeKey) await writeEdgePayload(edgeKey, row.payload, stale ? 60 : CACHE_TTL_MS / 1000);
      if (stale && now - lastStaleRebuildAt > STALE_REBUILD_COOLDOWN_MS) {
        lastStaleRebuildAt = now; // at most one background rebuild per isolate per minute
        await deferRebuild(rebuild(), req);
      }
      return radarJsonResponse(req, row.payload, {
        'Cache-Control': stale ? 'public, s-maxage=60, stale-while-revalidate=120' : publicHeaders['Cache-Control'],
        'X-Cache': stale ? 'ROW-STALE' : 'ROW-HIT',
      });
    }

    // No usable row (first request after deploy, or the table is empty): build it, but never hold the request
    // past the budget. Past it, the build keeps running after the response and the client is told to retry.
    if (process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED === "true" && !memoryCache && now - lastMissBuildAt < MISS_BUILD_COOLDOWN_MS) {
      return NextResponse.json({ error: 'warming up', retryAfter: 5 }, { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' } });
    }
    lastMissBuildAt = now;
    // Inline, the build is capped at a page budget as well as the wall clock. Whichever ends the inline attempt, the
    // work that has to finish after the response is the UNCAPPED rebuild: deferring the capped promise would let it
    // throw RadarAggregateIncompleteError in the background, write no row and leave the radar un-repaired. So the
    // deferred promise is the capped build chained into a full one, and it is built here rather than at the defer
    // site so the timer branch cannot pick the wrong one.
    const building = rebuild({ maxPages: RADAR_INLINE_PAGE_BUDGET });
    // What this request waits on: either outcome of the budget is "no payload yet", not an error to the visitor.
    const inline = building.catch((err) => {
      if (err instanceof RadarAggregateIncompleteError) return null;
      throw err;
    });
    let budgetTimer: ReturnType<typeof setTimeout> | undefined;
    const payload = await Promise.race([inline, new Promise<null>((r) => { budgetTimer = setTimeout(() => r(null), RADAR_BUILD_BUDGET_MS); })]);
    if (budgetTimer) clearTimeout(budgetTimer);
    if (!payload) {
      // The post-response work is the capped build chained into a full one when it ran out of pages, and the chain is
      // built here rather than before the race. Built before, it existed on every request and was consumed only on
      // this branch, so when the inline build failed with a real error the chained promise rejected with nobody
      // holding it: three unhandled rejections on a shard where all 2001 tests passed. Chaining at the defer site
      // keeps the same task on the path that defers it and leaves no unread promise on the path that does not.
      await deferRebuild(building.catch((err) => {
        if (err instanceof RadarAggregateIncompleteError) return rebuild();
        throw err;
      }), req);
      if (memoryCache) {
        return radarJsonResponse(req, memoryCache.payload, { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120', 'X-Cache': 'STALE' });
      }
      return NextResponse.json({ error: 'warming up', retryAfter: 5 }, { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' } });
    }

    if (edgeKey) await writeEdgePayload(edgeKey, payload, CACHE_TTL_MS / 1000);

    return radarJsonResponse(req, payload, {
      ...publicHeaders,
      'X-Cache': 'MISS',
    });
  } catch (err: any) {
    log.error("Radar Aggregation Error", { error: err?.message || String(err) });
    reportRequestErrorToSentry(req, err);
    // Stale-serve: an aggregation failure never replaces a usable (expired) in-isolate aggregate with a 500.
    if (memoryCache) {
      return radarJsonResponse(req, memoryCache.payload, {
        'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
        'X-Cache': 'STALE',
      });
    }
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
