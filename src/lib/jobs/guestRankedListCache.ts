/**
 * In-process ranked-list cache for GUEST recommended-feed pages (owner report 6 Dec: "Loading
 * Positions..." hangs on continuation pages).
 *
 * Why: /api/jobs/recommended re-runs the full candidate-pool query (up to 1000 rows, ordered
 * posted_at DESC, id DESC) plus the full ranking and per-company cap on EVERY page, then slices
 * one 25-row page out of the result. For guests nothing in that pipeline depends on the requester
 * (no onboarding answers, no resume, no eligibility prefs), so pages 2..N repeat identical work -
 * and can even drift (new ingest between pages = duplicates/skips). The Redis ranked-list cache
 * (#978) never applies to guests: it requires a signed-in user.
 *
 * What this does: caches the composed ranked id order (post-cap, pre-slice) per filter signature
 * for a short TTL, in process. A hit turns a continuation page into one fetch-by-id of the page's
 * rows under the same visibility/active filters (fetchCachedPage in the route). Rows are re-read
 * per page, so masking, entitlement formatting and active-state are always current; only the
 * ORDER is frozen for the TTL - the same staleness contract as the existing 5-minute in-process
 * pool cache in jobs/service.ts and the #978 Redis cache.
 *
 * Guests only: a signed-in user's answers, eligibility and entitlement change the ranking and the
 * payload, so they never use this cache. Module-level singleton: Next.js route modules are
 * long-lived per warm instance; cold instances simply miss once.
 */

export const GUEST_RANKED_LIST_TTL_MS = 5 * 60 * 1000;
export const GUEST_RANKED_LIST_MAX_ENTRIES = 64;

export interface GuestRankedListEntry {
  ids: string[];
  computedAt: number;
}

/** Pure key: everything that changes the ranking inputs for a guest, and nothing else. */
export function guestRankedListKey(input: {
  targetTable: string;
  paramsSignature: string;
  answersHash: string;
  /** Pool composition mode ("base" or "tc" when tier continuation is on), so a flag flip never serves the other mode's list. */
  poolMode?: string;
}): string {
  return `${input.targetTable}|${input.answersHash}|${input.poolMode ?? "base"}|${input.paramsSignature}`;
}

export class GuestRankedListCache {
  private entries = new Map<string, GuestRankedListEntry>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  get(key: string): string[] | null {
    const e = this.entries.get(key);
    if (!e) return null;
    if (this.now() - e.computedAt >= GUEST_RANKED_LIST_TTL_MS) {
      this.entries.delete(key);
      return null;
    }
    return e.ids;
  }

  set(key: string, ids: string[]): void {
    // Refresh recency on overwrite, then evict oldest inserts past the bound (FIFO).
    this.entries.delete(key);
    this.entries.set(key, { ids: [...ids], computedAt: this.now() });
    while (this.entries.size > GUEST_RANKED_LIST_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

let singleton: GuestRankedListCache | null = null;
export function guestRankedListCache(): GuestRankedListCache {
  return (singleton ??= new GuestRankedListCache());
}

/**
 * Redis tier (the 3.3s -> ~1.3s continuation-page patch): the in-process singleton above only
 * survives within one warm serverless instance, so a guest's page 2 lands on a cold instance and
 * misses. Upstash Redis (src/lib/cache/redis.ts) is shared across instances. This store reads
 * in-process first, falls through to Redis, and writes back to both; with no Upstash env the
 * adapter is the fail-open Noop and behaviour reduces to the in-process cache. Guests only: the
 * route never constructs a key for a signed-in user (answers/eligibility/entitlement change the
 * ranking), so signed-in and paid traffic never touches this store.
 */

import { getRedis, type RedisAdapter } from "@/lib/cache/redis";

export const GUEST_RANKED_LIST_REDIS_TTL_SECONDS = GUEST_RANKED_LIST_TTL_MS / 1000;
export const GUEST_RANKED_LIST_REDIS_PREFIX = "cm:guest-ranked:v1:";

export interface GuestRankedListStore {
  get(key: string): Promise<string[] | null>;
  set(key: string, ids: string[]): Promise<void>;
}

function parseIds(raw: string | null): string[] | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null; // Corrupt cache bytes are a miss, never a request error.
  }
  if (!Array.isArray(parsed) || parsed.some((x) => typeof x !== "string")) return null;
  return parsed as string[];
}

export function createGuestRankedListStore(opts: { redis?: RedisAdapter; memory?: GuestRankedListCache } = {}): GuestRankedListStore {
  const redis = opts.redis ?? getRedis();
  const memory = opts.memory ?? guestRankedListCache();
  return {
    async get(key) {
      const local = memory.get(key);
      if (local) return local;
      const ids = parseIds(await redis.get(GUEST_RANKED_LIST_REDIS_PREFIX + key));
      if (ids) memory.set(key, ids); // Backfill the instance-local tier for follow-up pages.
      return ids;
    },
    async set(key, ids) {
      memory.set(key, ids);
      // Fail-open: a Redis write failure still leaves the in-process tier populated.
      await redis.set(GUEST_RANKED_LIST_REDIS_PREFIX + key, JSON.stringify(ids), { exSeconds: GUEST_RANKED_LIST_REDIS_TTL_SECONDS });
    },
  };
}

let storeSingleton: GuestRankedListStore | null = null;
export function guestRankedListStore(): GuestRankedListStore {
  return (storeSingleton ??= createGuestRankedListStore());
}

/** Test helper: drop the memoized store (and its memoized Redis adapter). */
export function resetGuestRankedListStoreForTests(): void {
  storeSingleton = null;
}
