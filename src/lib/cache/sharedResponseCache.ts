/**
 * Row 73: shared (non-personalised) response cache for GET /api/jobs/search, behind SHARED_RESPONSE_CACHE_ENABLED
 * (server, strict "true", default OFF). Also needs RANKING_POOL_VERSION (the ingestion wave = data version); absent
 * means no cache. Without Upstash credentials getRedis() is the no-op adapter, so ON alone caches nothing.
 *
 * Key: cc:v1:resp:{route}:t-{tier}:c-{country scope}:dv-{data version}:sv-{schema version}:q-{normalised query}
 * Safety:
 *  - Only requests with NO Authorization header are looked up or stored (tier "guest"). Signed-in Free/Pro bodies carry
 *    per-user data (matchScore from the user's answers, preferred currency, eligibility preference), so they bypass.
 *  - The stored value repeats tier, data version and schema version; a read with any mismatch is a miss.
 *  - A body with isPro: true or any non-null matchScore is never stored.
 *  - Hard max age MAX_AGE_SECONDS checked on read (store TTL is the same, but is not trusted).
 *  - Any cache error = the normal path. The cache never adds an error and never changes a status.
 */
import { filterSignature, KEY_PREFIX } from "@/lib/checklist/sharedCacheContract";
import { getRedis, type RedisAdapter } from "@/lib/cache/redis";

export const SHARED_RESPONSE_CACHE_FLAG = "SHARED_RESPONSE_CACHE_ENABLED";
export const SEARCH_RESPONSE_SCHEMA_VERSION = "search-response-v1";
export const MAX_AGE_SECONDS = 120;
/** Stale-while-revalidate: with `allowStale`, an entry older than MAX_AGE_SECONDS but younger than this is served once while a refresh runs. */
export const STALE_MAX_AGE_SECONDS = 600;

export type Tier = "guest" | "free" | "pro";
export interface ResponseKeyInput { route: string; query: URLSearchParams; tier: Tier; countryScope: string; dataVersion: string; schemaVersion: string }
interface StoredValue { schemaVersion: string; dataVersion: string; tier: Tier; storedAt: number; body: string }

const UNSAFE = /[:*?[\]\s]/;
const part = (name: string, v: string) => {
  if (!v || UNSAFE.test(v)) throw new Error(`shared response cache: bad ${name}`);
  return v;
};

/** Sorted keys, multi-values as sets, empty values dropped (contract filterSignature: exact JSON, collision-free). */
export function normaliseQuery(q: URLSearchParams): string {
  const f: Record<string, string | string[]> = {};
  for (const k of Array.from(new Set(Array.from(q.keys())))) { const all = q.getAll(k); f[k] = all.length > 1 ? all : all[0]; }
  return filterSignature(f);
}

export function countryScope(q: URLSearchParams): string {
  const c = (q.get("country_code") || q.get("country") || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : c ? encodeURIComponent(c) : "all";
}

export function buildResponseKey(i: ResponseKeyInput): string {
  if (!["guest", "free", "pro"].includes(i.tier)) throw new Error("shared response cache: bad tier");
  return [KEY_PREFIX, "resp", encodeURIComponent(i.route), `t-${i.tier}`, `c-${part("country", i.countryScope)}`,
    `dv-${part("dataVersion", i.dataVersion)}`, `sv-${part("schemaVersion", i.schemaVersion)}`, `q-${normaliseQuery(i.query)}`].join(":");
}

/** Null unless the stored value is for exactly this tier, data version and schema, and younger than the hard max age. */
export function readValue(raw: string | null, want: { tier: Tier; dataVersion: string; schemaVersion: string }, now: number): string | null {
  if (!raw) return null;
  let v: StoredValue;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v.body !== "string" || v.tier !== want.tier || v.dataVersion !== want.dataVersion || v.schemaVersion !== want.schemaVersion) return null;
  const age = now - v.storedAt;
  return Number.isFinite(age) && age >= 0 && age < MAX_AGE_SECONDS * 1000 ? v.body : null;
}

/** Like readValue, but also reports an entry that is past MAX_AGE_SECONDS and still inside STALE_MAX_AGE_SECONDS. Same tier, data version and schema checks. */
export function readEntry(raw: string | null, want: { tier: Tier; dataVersion: string; schemaVersion: string }, now: number): { body: string; fresh: boolean } | null {
  if (!raw) return null;
  let v: StoredValue;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v.body !== "string" || v.tier !== want.tier || v.dataVersion !== want.dataVersion || v.schemaVersion !== want.schemaVersion) return null;
  const age = now - v.storedAt;
  if (!Number.isFinite(age) || age < 0 || age >= STALE_MAX_AGE_SECONDS * 1000) return null;
  return { body: v.body, fresh: age < MAX_AGE_SECONDS * 1000 };
}

/** Guest bodies only: no Pro unlock and no per-user score anywhere. */
export function isSharedSafeBody(body: string): boolean {
  try {
    const b = JSON.parse(body);
    // A stable-search-session token is bound to one binding and one membership snapshot: never shared.
    return b?.isPro === false && b.session === undefined && Array.isArray(b.jobs) && b.jobs.every((j: { matchScore?: unknown }) => j?.matchScore === null || j?.matchScore === undefined);
  } catch { return false; }
}

/**
 * Drop cached search responses so the next request for any of them is a miss.
 *
 * Moderation needs this. A hidden job leaves public.jobs_public, but a page cached before the hide still
 * contains it, and a cached body cannot be filtered after the fact. Response keys are the filter, not the job,
 * so the entries do not index their member jobs and the namespace is the only unit that can be dropped - the
 * same conclusion the invalidation planner reaches for ranking entries under job_expiry
 * (src/lib/checklist/sharedCacheContract.ts, "do not index member jobs, so ... can only be removed by
 * dropping them"). Cost is paid only when an admin changes a job's visibility: each dropped page refills on
 * its next read. Bounded by maxKeys so one click cannot turn into an unbounded scan.
 */
export async function purgeSharedResponseCache(
  redis: RedisAdapter,
  opts: { pattern?: string; maxKeys?: number; pageSize?: number } = {},
): Promise<{ deleted: number; scanned: number; complete: boolean }> {
  const pattern = opts.pattern ?? `${KEY_PREFIX}:resp:*`;
  const maxKeys = opts.maxKeys ?? 5000;
  const pageSize = opts.pageSize ?? 200;
  if (!redis.isEnabled()) return { deleted: 0, scanned: 0, complete: false };
  let cursor = "0";
  let scanned = 0;
  let deleted = 0;
  for (let pages = 0; pages < 200; pages++) {
    const page = await redis.scan(pattern, cursor, pageSize);
    cursor = page.cursor;
    scanned += page.keys.length;
    if (page.keys.length > 0) deleted += await redis.delMany(page.keys);
    if (!cursor || cursor === "0") return { deleted, scanned, complete: true };
    if (scanned >= maxKeys) break;
  }
  return { deleted, scanned, complete: false };
}

export interface SharedSearchCache {
  hit: Response | null;
  /** Only with opts.allowStale: a past-max-age guest body to serve now, while the caller refreshes it. */
  stale?: Response | null;
  store: (res: Response) => Response | Promise<Response>;
}
const PASS: SharedSearchCache = { hit: null, store: (res) => res };

/**
 * OFF, signed-in, single-job (?id=), no data version or any error: { hit: null, store: identity }, the normal path.
 * `store` returns the same Response object it was given in every case.
 */
export async function sharedSearchCache(req: Request, env: (name: string) => string | undefined, opts: { redis?: RedisAdapter; now?: () => number; route?: string; allowStale?: boolean; skipRead?: boolean; waitUntil?: (p: Promise<unknown>) => void } = {}): Promise<SharedSearchCache> {
  if (env(SHARED_RESPONSE_CACHE_FLAG) !== "true") return PASS;
  try {
    const dataVersion = env("RANKING_POOL_VERSION");
    if (!dataVersion || req.headers.get("authorization")) return PASS;
    const query = new URL(req.url).searchParams;
    if (query.has("id")) return PASS;
    const now = opts.now ?? Date.now;
    // A body cached before the lock or salary-normalization flag was turned on holds different data: both states are part of the key.
    const want = { tier: "guest" as Tier, dataVersion, schemaVersion: `${SEARCH_RESPONSE_SCHEMA_VERSION}${env("LOCK_LOCATION_SALARY_ENABLED") === "true" ? "+lock" : ""}${env("SALARY_MIN_NORMALIZED_ENABLED") === "true" ? "+salnorm" : ""}` };
    const key = buildResponseKey({ route: opts.route ?? "/api/jobs/search", query, countryScope: countryScope(query), ...want });
    const redis = opts.redis ?? getRedis({ url: env("UPSTASH_REDIS_REST_URL"), token: env("UPSTASH_REDIS_REST_TOKEN") });
    const entry = opts.skipRead ? null : readEntry(await redis.get(key), want, now());
    if (entry?.fresh) return { hit: new Response(entry.body, { status: 200, headers: { "content-type": "application/json", "x-cm-shared-cache": "hit" } }), store: (r) => r };
    const stale = opts.allowStale && entry && !entry.fresh
      ? new Response(entry.body, { status: 200, headers: { "content-type": "application/json", "x-cm-shared-cache": "stale" } })
      : null;
    return {
      hit: null,
      stale,
      store: async (res) => {
        if (res.status !== 200) return res;
        // The clone is taken synchronously, before the response is handed on. With opts.waitUntil the Redis write
        // runs after the response is sent, so a cache miss no longer waits for one more round trip to the cache.
        let copy: Response;
        try { copy = res.clone(); } catch { return res; } // an unclonable response is served without caching
        const write = (async () => {
          try {
            const text = await copy.text();
            if (isSharedSafeBody(text)) await redis.set(key, JSON.stringify({ ...want, storedAt: now(), body: text }), { exSeconds: opts.allowStale ? STALE_MAX_AGE_SECONDS : MAX_AGE_SECONDS });
          } catch { /* a failed write never touches the response */ }
        })();
        if (opts.waitUntil) { try { opts.waitUntil(write); return res; } catch { /* no usable waitUntil: wait for the write */ } }
        await write;
        return res;
      },
    };
  } catch {
    return PASS;
  }
}

// ---- Task 10 (owner decision for #1152, 4 Dec): signed-in shared cache of user-independent ranked rows ----
// Design: docs/design/signed-in-shared-cache.md. Separate flag, OFF. Per-user fields are computed after the read.
export const SIGNED_IN_CACHE_FLAG = "SIGNED_IN_SHARED_CACHE_ENABLED";
export const SEARCH_ROWS_SCHEMA_VERSION = "search-rows-v1";
/** Computed per user after the read. An entry that contains any of these keys anywhere is never stored. */
export const PER_USER_FIELDS = ["matchScore", "matchBreakdown", "scoreRevision", "salary_display", "salary_original", "displayAnswers", "appliedEligibility", "isSaved", "saved", "userId", "user_id"] as const;

export interface RowsEntry { rows: unknown[]; hasNextPage: boolean; nextCursor: string | null; approximateTotalCount: number; totalCountScope: string }
export interface SignedInRowsCache { hit: RowsEntry | null; store: (e: RowsEntry) => Promise<void> }
const ROWS_PASS: SignedInRowsCache = { hit: null, store: async () => {} };

function hasPerUserKey(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasPerUserKey);
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => (PER_USER_FIELDS as readonly string[]).includes(k) || hasPerUserKey(x));
  return false;
}
export const isRowsEntrySafe = (e: RowsEntry) => Array.isArray(e?.rows) && !hasPerUserKey(e);

/**
 * Signed-in Free/Pro only (tier null = guest: bypass). OFF, no data version, ?id=, eligibility filtering active or any
 * error: the normal path. A hit returns the cached rows; the caller recomputes every per-user field from them.
 */
export async function signedInRowsCache(
  req: Request,
  env: (name: string) => string | undefined,
  ctx: { tier: "free" | "pro" | null; eligibilityActive: boolean },
  opts: { redis?: RedisAdapter; now?: () => number } = {},
): Promise<SignedInRowsCache> {
  if (env(SIGNED_IN_CACHE_FLAG) !== "true") return ROWS_PASS;
  try {
    const dataVersion = env("RANKING_POOL_VERSION");
    if (!dataVersion || (ctx.tier !== "free" && ctx.tier !== "pro") || ctx.eligibilityActive) return ROWS_PASS;
    const query = new URL(req.url).searchParams;
    if (query.has("id")) return ROWS_PASS;
    const now = opts.now ?? Date.now;
    const want = { tier: ctx.tier as Tier, dataVersion, schemaVersion: SEARCH_ROWS_SCHEMA_VERSION };
    const key = buildResponseKey({ route: "/api/jobs/search", query, countryScope: countryScope(query), ...want });
    const redis = opts.redis ?? getRedis({ url: env("UPSTASH_REDIS_REST_URL"), token: env("UPSTASH_REDIS_REST_TOKEN") });
    let hit: RowsEntry | null = null;
    try {
      const body = readValue(await redis.get(key), want, now());
      const parsed = body === null ? null : (JSON.parse(body) as RowsEntry);
      hit = parsed && isRowsEntrySafe(parsed) ? parsed : null;
    } catch {
      hit = null;
    }
    if (hit) return { hit, store: async () => {} };
    return {
      hit: null,
      store: async (e) => {
        try {
          if (isRowsEntrySafe(e)) await redis.set(key, JSON.stringify({ ...want, storedAt: now(), body: JSON.stringify(e) }), { exSeconds: MAX_AGE_SECONDS });
        } catch { /* a failed write never touches the response */ }
      },
    };
  } catch {
    return ROWS_PASS;
  }
}
