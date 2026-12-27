import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { reportRequestErrorToSentry } from '@/lib/monitoring/sentryServerReporter';

import { createLogger } from "@/lib/observability/logger";
import { singleFlight } from "@/lib/cache/singleFlight";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { radarJsonResponse } from "@/lib/api/radarResponse";
import { buildRadarPayload } from "@/lib/jobs/radarAggregate";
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
// The finish read runs beside the row read and may hold the response no longer than this; past it, the clock decides.
const INGEST_FINISH_READ_MS = 1_000;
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

/** Finish of the newest completed ingest in ms. NaN when there is none, or when the read fails or runs past its limit. */
async function newestIngestFinish(supabase: any): Promise<number> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((r) => { timer = setTimeout(() => r(null), INGEST_FINISH_READ_MS); });
  const newest = await Promise.race([newestCompletedIngest(supabase).catch(() => null), expired]);
  clearTimeout(timer);
  return Date.parse(newest?.finished_at ?? '');
}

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
  // The service key is required, not preferred (27 Dec 2026). The fallback to NEXT_PUBLIC_SUPABASE_ANON_KEY did not
  // downgrade the route to a different role in any useful sense - it failed closed, because radar_location_groups is
  // executable by service_role only (migration 20261223f names this fallback in its comment). What it did do was
  // disguise an outage: a missing env var surfaced as "permission denied for function radar_location_groups" from
  // PostgREST, which sends the next person to the grants. The check happens here, before a client is built, and the
  // error names the variable, so the outage says what it is.
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceKey) {
    const missing = [
      !supabaseUrl ? "NEXT_PUBLIC_SUPABASE_URL" : null,
      !serviceKey ? "SUPABASE_SERVICE_ROLE_KEY" : null,
    ].filter((name): name is string => name !== null);
    log.error("radar route cannot build its client: a required variable is unset", { event: "radar.credentials_missing", missing });
    return NextResponse.json(
      { error: `Supabase credentials not configured: ${missing.join(", ")} is not set` },
      { status: 500 }
    );
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  const publicHeaders = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' };

  // Rebuild the aggregate and refresh the stored row. Used inline on a miss and in the background on a stale row.
  const rebuild = () =>
    singleFlight("radar:aggregate", async () => {
      const fresh = await computeRadarPayload(supabase, Date.now());
      await writeRadarCacheRow(supabase, fresh);
      return fresh;
    });

  try {
    // Stored aggregate (one small row). Fresh: serve it. Stale: serve it now and rebuild after the response.
    const [row, ingestFinish] = await Promise.all([readRadarCacheRow(supabase), newestIngestFinish(supabase)]);
    if (row) {
      memoryCache = { payload: row.payload, cachedAt: row.computedAt };
      // A finished ingest is what moves the counts, so its finish decides. The clock decides when either stamp is unreadable.
      const dataAsOf = Date.parse(row.payload.header.dataAsOf ?? '');
      const stale = Number.isFinite(ingestFinish) && Number.isFinite(dataAsOf)
        ? ingestFinish > dataAsOf
        : now - row.computedAt >= RADAR_ROW_FRESH_MS;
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
    const building = rebuild();
    let budgetTimer: ReturnType<typeof setTimeout> | undefined;
    const payload = await Promise.race([building, new Promise<null>((r) => { budgetTimer = setTimeout(() => r(null), RADAR_BUILD_BUDGET_MS); })]);
    if (budgetTimer) clearTimeout(budgetTimer);
    if (!payload) {
      await deferRebuild(building, req);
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
