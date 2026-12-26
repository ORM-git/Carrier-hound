import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { reportRequestErrorToSentry } from '@/lib/monitoring/sentryServerReporter';

import { createLogger } from "@/lib/observability/logger";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { radarJsonResponse } from "@/lib/api/radarResponse";
import { readRadarCacheRow, RADAR_ROW_FRESH_MS } from "@/lib/cache/radarAggregateRow";

const baseLog = createLogger({ context: { route: "/api/radar" } });

export const runtime = 'edge';

// In-memory cache for ultra-fast responses (5-minute TTL)
interface CachedRadarData {
  payload: any;
  cachedAt: number;
}

let memoryCache: CachedRadarData | null = null;

/*
 * This route does not build the aggregate. It reads the stored row and serves it (owner, 26 Dec 2026).
 *
 * It used to fire `deferRebuild(rebuild())` on a stale row and build inline under a 12s budget on a miss. Both were a
 * reader paying for work the ingest pipeline owns: `radar_location_groups` has no LIMIT, walks the whole active set and
 * aggregates it, with a recorded mean of 18.6s and a max of 78.4s across 163 calls - and the guest feed's p50 doubled in
 * the half hour after an ingest run closed. The refresh now rides the ingest run itself (`scripts/ingest.ts` writes the
 * row when a run closes), so the worst-case age of this payload is one ingest cadence, and a cold row is answered as
 * "warming up" instead of being built by whoever asked first.
 */
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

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

  try {
    // Stored aggregate (one small row). Fresh: serve it. Stale: serve it now and rebuild after the response.
    const row = hasServiceRole ? await readRadarCacheRow(supabase) : null;
    if (row) {
      memoryCache = { payload: row.payload, cachedAt: row.computedAt };
      const stale = now - row.computedAt >= RADAR_ROW_FRESH_MS;
      if (edgeKey) await writeEdgePayload(edgeKey, row.payload, stale ? 60 : CACHE_TTL_MS / 1000);
      return radarJsonResponse(req, row.payload, {
        'Cache-Control': stale ? 'public, s-maxage=60, stale-while-revalidate=120' : publicHeaders['Cache-Control'],
        'X-Cache': stale ? 'ROW-STALE' : 'ROW-HIT',
        // Named for what it is, so a client or a diagnostic can tell an older payload from a fresh one without reading
        // the age out of the body. The refresh belongs to the ingest run; this header is the honest part.
        ...(stale ? { 'X-Radar-Stale': '1' } : {}),
      });
    }

    // No usable row: the ingest run has not written one yet. Answer immediately and honestly rather than build it here
    // - the build is the ingest pipeline's, and a reader who waits 12 seconds for it is a reader paying for the cron.
    return NextResponse.json(
      { error: 'warming up', retryAfter: 5 },
      { status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'no-store', 'X-Radar-Cold': '1' } }
    );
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
