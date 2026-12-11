import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

import { reportRequestErrorToSentry } from '@/lib/monitoring/sentryErrorReporter';

import { createLogger } from "@/lib/observability/logger";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { radarJsonResponse } from "@/lib/api/radarResponse";
import { readRadarCacheRow, RADAR_ROW_FRESH_MS } from "@/lib/cache/radarAggregateRow";

const baseLog = createLogger({ context: { route: "/api/radar" } });

export const runtime = 'edge';

/**
 * GET /api/radar serves one stored snapshot row and never rebuilds.
 *
 * The rebuild is a job at the end of each ingest run (scripts/refresh-radar-cache.ts). Building here, on a user
 * request path, is what put a 662-request aggregate read in front of a user and, when that read outran the route's
 * budget, served a four-day-old aggregate. A missing row is a 503 that says so, and a stale row is served with its
 * real age in X-Snapshot-Age-Seconds so staleness is visible rather than inferred.
 */
interface CachedRadarData {
  payload: any;
  capturedAt: number;
}

let memoryCache: CachedRadarData | null = null;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function ageSeconds(capturedAt: number, now: number): string {
  if (!Number.isFinite(capturedAt) || capturedAt <= 0) return '';
  return String(Math.max(0, Math.round((now - capturedAt) / 1000)));
}

export async function GET(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const now = Date.now();

  if (memoryCache && now - memoryCache.capturedAt < CACHE_TTL_MS) {
    return radarJsonResponse(req, memoryCache.payload, {
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
      'X-Cache': 'HIT',
      'X-Snapshot-Age-Seconds': ageSeconds(memoryCache.capturedAt, now),
    });
  }

  // Shared edge cache (best effort): a cold isolate reuses the last snapshot it saw without touching the database.
  let edgeKey: Request | null = null;
  try {
    edgeKey = edgeCacheKey(req.url, "radar:snapshot:v2");
  } catch {}
  if (edgeKey) {
    const shared = await readEdgePayload<{ payload: any; capturedAt: number }>(edgeKey);
    if (shared && typeof shared === 'object' && shared.payload?.header) {
      memoryCache = { payload: shared.payload, capturedAt: shared.capturedAt };
      return radarJsonResponse(req, shared.payload, {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
        'X-Cache': 'EDGE-HIT',
        'X-Snapshot-Age-Seconds': ageSeconds(shared.capturedAt, now),
      });
    }
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceKey) {
    return NextResponse.json({ error: 'Supabase credentials not configured' }, { status: 500 });
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });

  try {
    const row = await readRadarCacheRow(supabase);
    if (!row) {
      return NextResponse.json(
        { error: 'radar snapshot has not been built yet', retryAfter: 60 },
        { status: 503, headers: { 'Retry-After': '60', 'Cache-Control': 'no-store' } }
      );
    }

    memoryCache = { payload: row.payload, capturedAt: row.capturedAt };
    const stale = now - row.capturedAt >= RADAR_ROW_FRESH_MS;
    if (edgeKey) await writeEdgePayload(edgeKey, { payload: row.payload, capturedAt: row.capturedAt }, stale ? 60 : CACHE_TTL_MS / 1000);

    return radarJsonResponse(req, row.payload, {
      'Cache-Control': stale ? 'public, s-maxage=60, stale-while-revalidate=120' : 'public, s-maxage=300, stale-while-revalidate=600',
      'X-Cache': stale ? 'ROW-STALE' : 'ROW-HIT',
      'X-Snapshot-Age-Seconds': ageSeconds(row.capturedAt, now),
    });
  } catch (err: any) {
    log.error("Radar Snapshot Read Error", { error: err?.message || String(err) });
    reportRequestErrorToSentry(req, err);
    if (memoryCache) {
      return radarJsonResponse(req, memoryCache.payload, {
        'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120',
        'X-Cache': 'STALE',
        'X-Snapshot-Age-Seconds': ageSeconds(memoryCache.capturedAt, now),
      });
    }
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
