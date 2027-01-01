import { NextResponse } from 'next/server';
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from '@supabase/supabase-js';

import { reportRequestErrorToSentry } from '@/lib/monitoring/sentryServerReporter';

import { createLogger } from "@/lib/observability/logger";
import { singleFlight } from "@/lib/cache/singleFlight";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { radarJsonResponse } from "@/lib/api/radarResponse";
import { buildRadarPayload, RadarGroupsUnavailableError, radarRefreshNeeded } from "@/lib/jobs/radarAggregate";
import { newestCompletedIngest } from "@/lib/jobs/ingestFreshness";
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
const STALE_REBUILD_COOLDOWN_MS = 60_000;
let lastStaleRebuildAt = 0;
// Cold-miss guard (RADAR_MISS_BUILD_COOLDOWN_ENABLED, default off). singleFlight is a per-call pass-through, so with
// no stored row every request starts its own full aggregate read. When on, one isolate starts at most one such build
// a minute; the other requests get the same 503 warming answer at once instead of piling on the database.
const MISS_BUILD_COOLDOWN_MS = 60_000;
let lastMissBuildAt = 0;

const warmingUp = () =>
  NextResponse.json({ error: 'warming up', retryAfter: 5 }, { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store' } });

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

async function computeRadarPayload(supabase: any, now: number): Promise<any> {
  const payload = await buildRadarPayload(supabase);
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
    const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "API /radar");
    if (empty) return NextResponse.json(empty, { status: 500 });
    return NextResponse.json({ error: 'Supabase credentials not configured' }, { status: 500 });
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  const hasServiceRole = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
  const publicHeaders = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' };

  // Rebuild the aggregate and refresh the stored row. Used inline on a miss and in the background on a stale row.
  const rebuild = () =>
    singleFlight("radar:aggregate", async () => {
      const fresh = await computeRadarPayload(supabase, Date.now());
      if (hasServiceRole) await writeRadarCacheRow(supabase, fresh);
      return fresh;
    });

  // An old row is not a wrong row (row 424). The scheduled refresh skips when no ingest has finished since the row was
  // built, and a skip leaves `computed_at` where it was, so between ingests every row passes RADAR_ROW_FRESH_MS and each
  // isolate used to start a full aggregate to produce the counts it had just served. This is the refresh's own question,
  // and one rule more: with no completed ingest to read, a reader rebuilds nothing. The row is there to serve, and the
  // scheduled refresh is the one that rebuilds when it cannot tell.
  const rebuildIfIngestFinished = async (cachedDataAsOf: string | null | undefined) => {
    const newestIngestFinishedAt = (await newestCompletedIngest(supabase))?.finished_at;
    if (!newestIngestFinishedAt || !radarRefreshNeeded({ hasRow: true, cachedDataAsOf, newestIngestFinishedAt })) return;
    try {
      await rebuild();
    } catch (err) {
      // The grouped read already logged why. The stored row stays, and the scheduled refresh is due.
      if (!(err instanceof RadarGroupsUnavailableError)) throw err;
    }
  };

  try {
    // Stored aggregate (one small row). Fresh: serve it. Old: serve it now, and look for a newer ingest after the response.
    const row = hasServiceRole ? await readRadarCacheRow(supabase) : null;
    if (row) {
      memoryCache = { payload: row.payload, cachedAt: row.computedAt };
      const stale = now - row.computedAt >= RADAR_ROW_FRESH_MS;
      if (edgeKey) await writeEdgePayload(edgeKey, row.payload, stale ? 60 : CACHE_TTL_MS / 1000);
      if (stale && now - lastStaleRebuildAt > STALE_REBUILD_COOLDOWN_MS) {
        lastStaleRebuildAt = now; // at most one background check per isolate per minute
        await deferRebuild(rebuildIfIngestFinished(row.payload.header.dataAsOf), req);
      }
      return radarJsonResponse(req, row.payload, {
        'Cache-Control': stale ? 'public, s-maxage=60, stale-while-revalidate=120' : publicHeaders['Cache-Control'],
        'X-Cache': stale ? 'ROW-STALE' : 'ROW-HIT',
      });
    }

    // No usable row (first request after deploy, or the table is empty): build it, but never hold the request
    // past the budget. Past it, the build keeps running after the response and the client is told to retry.
    if (process.env.RADAR_MISS_BUILD_COOLDOWN_ENABLED === "true" && !memoryCache && now - lastMissBuildAt < MISS_BUILD_COOLDOWN_MS) {
      return warmingUp();
    }
    lastMissBuildAt = now;
    const building = rebuild();
    let budgetTimer: ReturnType<typeof setTimeout> | undefined;
    const payload = await Promise.race([building, new Promise<null>((r) => { budgetTimer = setTimeout(() => r(null), RADAR_BUILD_BUDGET_MS); })]);
    if (budgetTimer) clearTimeout(budgetTimer);
    if (!payload) {
      await deferRebuild(building, req);
      if (memoryCache) {
        return radarJsonResponse(req, memoryCache.payload, { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120', 'X-Cache': 'STALE' });
      }
      return warmingUp();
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
    // No stored row and no grouped read: the scheduled refresh writes the row, so the client is told to come back.
    if (err instanceof RadarGroupsUnavailableError) return warmingUp();
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
