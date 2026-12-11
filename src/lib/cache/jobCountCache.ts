/**
 * Shared exact job count for the Radar globe drawer (Upstash), behind JOB_COUNT_CACHE_ENABLED
 * (server, strict "true", default OFF).
 *
 * Why: the globe drawer asks PostgREST for an exact count on every city click. Measured against the live
 * database on 2026-12-11 under the service-role identity (so `location` is not masked), the drawer's
 * exact predicate is an index-only scan of the whole active set: 490,000-520,000 buffers and
 * 59,000-67,000 heap fetches to count 634,000 rows, whatever the filter selects. Server-side that took
 * between 1.4 s and 43 s across filter sets and cache states (London, Bangalore and worldwide-remote
 * each measured warm and cold), and a repeat run is not cheaper. The predicate is an unindexed
 * `location ILIKE '%city%'` on top of the base one, so the cost tracks the corpus and not the match.
 * The number is displayed ("Showing 10 of 4,318 roles"), so it cannot simply be dropped, and it cannot
 * be made to fit in a request either.
 *
 * What is stored: one entry per filter set, holding the exact count and when Postgres produced it.
 *  - Key:    cc:v1:jobcount:{signature}, signature = "c" + fnv1a32 of the canonical params.
 *  - Value:  {"n":4318,"computedAt":1765...,"params":{...}} - params are kept so the warm job can
 *            recompute an entry without being told what it was.
 *  - Fresh:  COUNT_FRESH_SECONDS, served without touching Postgres.
 *  - Stale:  up to COUNT_STALE_SECONDS, served while a refresh runs in the background.
 *  - Beyond: a miss. Never served, never extrapolated.
 *
 * The count does not depend on the viewer: the view's row predicate is `jobs.is_active = true` plus the
 * caller's filters, and the paid check only appears inside masking CASE expressions, which change values
 * and not row membership. So one entry serves guest, Free and Pro. Do not add the viewer to the key:
 * if the viewer ever enters the row predicate this assumption breaks silently and every viewer gets
 * someone else's count.
 *
 * Every failure is a miss. The cache never throws, never changes a status and never invents a number.
 */
import { getRedis, type RedisAdapter } from "@/lib/cache/redis";

export const JOB_COUNT_CACHE_FLAG = "JOB_COUNT_CACHE_ENABLED";
export const COUNT_FRESH_SECONDS = 120;
export const COUNT_STALE_SECONDS = 900;
export const COUNT_STORE_TTL_SECONDS = 3600;
export const COUNT_GUARD_SECONDS = 10;
export const COUNT_REGISTRY_LIMIT = 200;

export interface JobCountParams {
  /** City name for the `location ILIKE` match. Absent when the drawer is the worldwide-remote one. */
  city?: string;
  /** The worldwide-remote drawer: `remote_scope = worldwide OR location ILIKE '%remote%'`. */
  worldwide?: boolean;
  country?: string;
  category?: string;
  remote?: boolean;
  internship?: boolean;
  verified?: boolean;
}

export interface JobCountEntry {
  n: number;
  computedAt: number;
  params?: JobCountParams;
}

export interface JobCountRead {
  entry: JobCountEntry | null;
  /** Seconds since the entry was computed. Null when there is no usable entry. */
  ageSeconds: number | null;
  fresh: boolean;
}

export function jobCountCacheEnabled(env: (name: string) => string | undefined = (n) => { try { return process.env[n]; } catch { return undefined; } }): boolean {
  return env(JOB_COUNT_CACHE_FLAG) === "true";
}

/** FNV-1a 32 bit, hex. Only used to build a fixed-length key from the canonical params. */
export function fnv1a32(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Drops unset keys and lowercases nothing: the caller has already normalised the values. */
export function canonicalParams(p: JobCountParams): JobCountParams {
  const out: JobCountParams = {};
  if (p.city) out.city = p.city;
  if (p.worldwide) out.worldwide = true;
  if (p.country) out.country = p.country;
  if (p.category) out.category = p.category;
  if (p.remote) out.remote = true;
  if (p.internship) out.internship = true;
  if (p.verified) out.verified = true;
  return out;
}

export function countSignature(p: JobCountParams): string {
  const c = canonicalParams(p);
  const ordered: Record<string, string | boolean> = {};
  for (const k of Object.keys(c).sort()) ordered[k] = c[k as keyof JobCountParams] as string | boolean;
  return `c${fnv1a32(JSON.stringify(ordered))}`;
}

const KEY = (sig: string) => `cc:v1:jobcount:${sig}`;
const GUARD = (sig: string) => `cc:v1:jobcount:guard:${sig}`;
const MISSES = (sig: string) => `cc:v1:jobcount:miss:${sig}`;
export const COUNT_REGISTRY_KEY = "cc:v1:jobcount:registry";

function parseEntry(raw: string | null): JobCountEntry | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<JobCountEntry>;
    if (!v || typeof v.n !== "number" || !Number.isFinite(v.n) || v.n < 0) return null;
    if (typeof v.computedAt !== "number" || !Number.isFinite(v.computedAt)) return null;
    return { n: Math.floor(v.n), computedAt: v.computedAt, params: v.params };
  } catch {
    return null;
  }
}

export async function readJobCount(sig: string, now: number = Date.now(), redis: RedisAdapter = getRedis()): Promise<JobCountRead> {
  try {
    const entry = parseEntry(await redis.get(KEY(sig)));
    if (!entry) return { entry: null, ageSeconds: null, fresh: false };
    const ageSeconds = Math.max(0, Math.floor((now - entry.computedAt) / 1000));
    if (ageSeconds >= COUNT_STALE_SECONDS) return { entry: null, ageSeconds: null, fresh: false };
    return { entry, ageSeconds, fresh: ageSeconds < COUNT_FRESH_SECONDS };
  } catch {
    return { entry: null, ageSeconds: null, fresh: false };
  }
}

export async function writeJobCount(sig: string, n: number, params: JobCountParams, now: number = Date.now(), redis: RedisAdapter = getRedis()): Promise<boolean> {
  if (!Number.isFinite(n) || n < 0) return false;
  const value: JobCountEntry = { n: Math.floor(n), computedAt: now, params: canonicalParams(params) };
  try {
    return await redis.set(KEY(sig), JSON.stringify(value), { exSeconds: COUNT_STORE_TTL_SECONDS });
  } catch {
    return false;
  }
}

/**
 * Returns true for the one caller that should compute. Everyone else serves stale or null.
 * `singleFlight` cannot do this: it is a per-call pass-through now, because a promise created by one
 * Cloudflare request cannot be awaited by another.
 */
export async function claimCountCompute(sig: string, redis: RedisAdapter = getRedis()): Promise<boolean> {
  try {
    const n = await redis.incr(GUARD(sig));
    if (n === null) return true; // no backend: do not block the computation on a guard we cannot take
    if (n === 1) {
      await redis.set(GUARD(sig), "1", { exSeconds: COUNT_GUARD_SECONDS });
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Records that someone asked for a count we did not have, so the warm job can learn which filter sets
 * are real. Best effort: a failure here must not affect the response.
 */
export async function recordCountMiss(sig: string, params: JobCountParams, redis: RedisAdapter = getRedis()): Promise<void> {
  try {
    await redis.incr(MISSES(sig));
    const raw = await redis.get(COUNT_REGISTRY_KEY);
    let list: Array<{ sig: string; params: JobCountParams; misses: number }> = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed.filter((e) => e && typeof e.sig === "string" && e.params && typeof e.params === "object");
      } catch {
        list = [];
      }
    }
    const existing = list.find((e) => e.sig === sig);
    if (existing) existing.misses += 1;
    else list.push({ sig, params: canonicalParams(params), misses: 1 });
    list.sort((a, b) => b.misses - a.misses);
    await redis.set(COUNT_REGISTRY_KEY, JSON.stringify(list.slice(0, COUNT_REGISTRY_LIMIT)), { exSeconds: 7 * 24 * 3600 });
  } catch {
    /* best effort */
  }
}

/** The filter sets the warm job should keep hot, most-requested first. */
export async function readWarmSignatures(limit: number, redis: RedisAdapter = getRedis()): Promise<Array<{ sig: string; params: JobCountParams }>> {
  try {
    const raw = await redis.get(COUNT_REGISTRY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e) => e && typeof e.sig === "string" && e.params && typeof e.params === "object")
      .slice(0, Math.max(0, limit))
      .map((e) => ({ sig: e.sig as string, params: e.params as JobCountParams }));
  } catch {
    return [];
  }
}
