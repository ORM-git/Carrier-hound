/**
 * /api/stats shared cache (Upstash), behind STATS_SHARED_CACHE_ENABLED (server, strict "true", default OFF).
 * The route's own s-maxage never reached the Cloudflare edge (cf-cache-status DYNAMIC), so every visit re-ran the
 * Supabase counts. Both bodies stored here are the same for every caller of their kind: "anon" is jobsToday /
 * updatedAt / newToday; "auth" is the platform aggregates for a verified signed-in caller. Neither holds per-user data.
 * The auth entry is only read or written after the bearer token was verified. TTL 45 s, hard max age checked on read.
 * No Upstash credentials = no-op adapter = the normal path. Any error is a miss; the cache never changes a status.
 */
import { getRedis } from "@/lib/cache/redis";

export const STATS_SHARED_CACHE_FLAG = "STATS_SHARED_CACHE_ENABLED";
export const STATS_CACHE_TTL_SECONDS = 45;
export type StatsCacheKind = "anon" | "auth";

const KEY = (kind: StatsCacheKind) => `cc:v1:stats:${kind}:sv-1`;

export function statsSharedCacheEnabled(): boolean {
  try { return process.env[STATS_SHARED_CACHE_FLAG] === "true"; } catch { return false; }
}

export async function readStatsCache(kind: StatsCacheKind, now: number = Date.now()): Promise<Record<string, unknown> | null> {
  if (!statsSharedCacheEnabled()) return null;
  try {
    const raw = await getRedis().get(KEY(kind));
    if (!raw) return null;
    const v = JSON.parse(raw) as { storedAt?: number; body?: Record<string, unknown> };
    if (!v || typeof v.storedAt !== "number" || !v.body || typeof v.body.jobsToday !== "number") return null;
    const age = now - v.storedAt;
    return Number.isFinite(age) && age >= 0 && age < STATS_CACHE_TTL_SECONDS * 1000 ? v.body : null;
  } catch { return null; }
}

export async function writeStatsCache(kind: StatsCacheKind, body: Record<string, unknown>, now: number = Date.now()): Promise<void> {
  if (!statsSharedCacheEnabled()) return;
  try { await getRedis().set(KEY(kind), JSON.stringify({ storedAt: now, body }), { exSeconds: STATS_CACHE_TTL_SECONDS }); } catch { /* miss */ }
}
