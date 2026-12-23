/**
 * Shared caches for GET /api/jobs/search, keyed by the full query and the data version.
 *
 * The guest cache that used to live here is gone: /jobs requires a session now (owner, 13 Dec 15:04, "login jaroori
 * he"), so there are no guest requests to serve from a shared entry. What remains is the signed-in cache of
 * user-independent rows (#1152), which the caller decorates per user after the read.
 */
import { filterSignature, KEY_PREFIX } from "@/lib/checklist/sharedCacheContract";
import { getRedis, type RedisAdapter } from "@/lib/cache/redis";

export const MAX_AGE_SECONDS = 120;
export type Tier = "guest" | "free" | "pro";
export interface ResponseKeyInput { route: string; query: URLSearchParams; tier: Tier; countryScope: string; dataVersion: string; schemaVersion: string;
  /**
   * The reader-derived scope the result set depends on but the URL does not carry (24 Dec): the eligibility country set,
   * the saved salary floor's currency, and whether preferred skills are ranking. Without it two Pro readers with
   * different saved countries collide on one key. `filterSignature` output, so it is canonical and collision-free.
   */
  scope: string }
interface StoredValue { schemaVersion: string; dataVersion: string; tier: Tier; storedAt: number; body: string; headers?: Record<string, string>; originRequestId?: string | null }

const UNSAFE = /[:*?[\]\s]/;
const part = (name: string, v: string) => {
  if (!v || UNSAFE.test(v)) throw new Error(`shared response cache: bad ${name}`);
  return v;
};

/** Sorted keys, multi-values as sets, empty values dropped (contract filterSignature: exact JSON, collision-free). */
/**
 * Params that must not reach the key (24 Dec). `cb` is the cache-buster every probe and every timing run appends, and `_`
 * is the usual cache-buster from HTTP libraries: both are unique per request, so including them mints a key nobody will
 * ever ask for again - a guaranteed miss plus a stored page no reader can hit, for every measured read.
 */
const VOLATILE_PARAMS = new Set(["cb", "_"]);

export function normaliseQuery(q: URLSearchParams): string {
  const f: Record<string, string | string[]> = {};
  for (const k of Array.from(new Set(Array.from(q.keys())))) {
    if (VOLATILE_PARAMS.has(k)) continue;
    const all = q.getAll(k); f[k] = all.length > 1 ? all : all[0];
  }
  return filterSignature(f);
}

export function countryScope(q: URLSearchParams): string {
  const c = (q.get("country_code") || q.get("country") || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(c) ? c : c ? encodeURIComponent(c) : "all";
}

export function buildResponseKey(i: ResponseKeyInput): string {
  if (!["guest", "free", "pro"].includes(i.tier)) throw new Error("shared response cache: bad tier");
  return [KEY_PREFIX, "resp", encodeURIComponent(i.route), `t-${i.tier}`, `c-${part("country", i.countryScope)}`,
    `dv-${part("dataVersion", i.dataVersion)}`, `sv-${part("schemaVersion", i.schemaVersion)}`,
    `s-${part("scope", i.scope)}`, `q-${normaliseQuery(i.query)}`].join(":");
}

/**
 * How long a stored page stays usable when the live read has failed (24 Dec). Ten minutes: a ten-minute-old page of job
 * postings is still a real page - postings move in hours - and it is only ever served on the failure path, never to a
 * reader whose read came back. Past this the entry is treated as absent.
 */
export const STALE_MAX_AGE_SECONDS = 600;

/** Null unless the stored value is for exactly this tier, data version and schema, and younger than the hard max age. */
export function readValue(raw: string | null, want: { tier: Tier; dataVersion: string; schemaVersion: string }, now: number): string | null {
  if (!raw) return null;
  let v: StoredValue;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v.body !== "string" || v.tier !== want.tier || v.dataVersion !== want.dataVersion || v.schemaVersion !== want.schemaVersion) return null;
  const age = now - v.storedAt;
  return Number.isFinite(age) && age >= 0 && age < MAX_AGE_SECONDS * 1000 ? v.body : null;
}

/**
 * The stale read (24 Dec): an entry past MAX_AGE_SECONDS and still inside STALE_MAX_AGE_SECONDS, for exactly this tier,
 * data version and schema. Never consulted on a healthy path - only when the live read has already failed, which is why
 * it returns the age with the body: the answer says how old the page it served is.
 */
export function readStaleValue(raw: string | null, want: { tier: Tier; dataVersion: string; schemaVersion: string }, now: number): { body: string; ageMs: number } | null {
  if (!raw) return null;
  let v: StoredValue;
  try { v = JSON.parse(raw); } catch { return null; }
  if (!v || typeof v.body !== "string" || v.tier !== want.tier || v.dataVersion !== want.dataVersion || v.schemaVersion !== want.schemaVersion) return null;
  const ageMs = now - v.storedAt;
  if (!Number.isFinite(ageMs) || ageMs < MAX_AGE_SECONDS * 1000 || ageMs >= STALE_MAX_AGE_SECONDS * 1000) return null;
  return { body: v.body, ageMs };
}
export const SIGNED_IN_CACHE_FLAG = "SIGNED_IN_SHARED_CACHE_ENABLED";
export const SEARCH_ROWS_SCHEMA_VERSION = "search-rows-v1";
/** Computed per user after the read. An entry that contains any of these keys anywhere is never stored. */
export const PER_USER_FIELDS = ["matchScore", "matchBreakdown", "scoreRevision", "salary_display", "salary_original", "displayAnswers", "appliedEligibility", "isSaved", "saved", "userId", "user_id"] as const;

export interface RowsEntry { rows: unknown[]; hasNextPage: boolean; nextCursor: string | null; approximateTotalCount: number; totalCountScope: string; pageSize: number }
export interface SignedInRowsCache {
  hit: RowsEntry | null;
  store: (e: RowsEntry) => Promise<void>;
  /**
   * The stored page for this key when it is past MAX_AGE_SECONDS and inside STALE_MAX_AGE_SECONDS (24 Dec). Read when
   * the live read has already failed, never before: this is the page served instead of a 503. Null when the flag is off,
   * when the key cannot be built, or when nothing is stored.
   */
  stale: () => Promise<RowsEntry | null>;
  /** Whether the cache is in play at all for this request, so the caller knows the stored-page answer is available. */
  enabled: boolean;
}
const ROWS_PASS: SignedInRowsCache = { hit: null, store: async () => {}, stale: async () => null, enabled: false };

function hasPerUserKey(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasPerUserKey);
  if (v && typeof v === "object") return Object.entries(v).some(([k, x]) => (PER_USER_FIELDS as readonly string[]).includes(k) || hasPerUserKey(x));
  return false;
}
/**
 * A SHORT page is never stored (owner, 13 Dec: "list rukna nhi chyiye"). A body that came back short can be a transient
 * shortfall - a rung that timed out, a pool that degraded - and storing it would hand every reader an end-of-list the
 * route could have filled, for the entry's whole life. This is the signed-in half of the rule the guest cache carried
 * before it was removed with the guest surface; the rule outlived the cache, so it moved here.
 */
export const isShortRowsPage = (e: RowsEntry): boolean => {
  const rows = Array.isArray(e?.rows) ? e.rows.length : null;
  const pageSize = Number(e?.pageSize);
  if (rows === null || !Number.isFinite(pageSize) || pageSize <= 0) return false;
  return rows < pageSize && !e?.hasNextPage;
};

export const isRowsEntrySafe = (e: RowsEntry) => Array.isArray(e?.rows) && !hasPerUserKey(e) && !isShortRowsPage(e);

/**
 * Signed-in Free/Pro only (tier null = guest: bypass). OFF, no data version, ?id=, eligibility filtering active or any
 * error: the normal path. A hit returns the cached rows; the caller recomputes every per-user field from them.
 */
export async function signedInRowsCache(
  req: Request,
  env: (name: string) => string | undefined,
  /**
   * `scope` is the reader-derived part of the key (24 Dec): the eligibility country set, the saved floor's currency and
   * whether preferred skills rank. It replaces the old "refuse to cache when eligibility filtering is active" rule,
   * which excluded most signed-in readers. A null scope means the caller could not establish it, and then there is
   * nothing safe to key on, so the cache is bypassed exactly as before.
   */
  ctx: { tier: "free" | "pro" | null; scope: string | null },
  opts: { redis?: RedisAdapter; now?: () => number; onState?: (state: string) => void } = {},
): Promise<SignedInRowsCache> {
  // What the cache did, reported to the caller so the answer can say it (23 Dec). A silent store failure and a working
  // cache that misses were indistinguishable from outside, which is how a cache that has never served a hit survived a
  // day of investigation: the only trace was a db mark that looked the same either way.
  const say = opts.onState ?? (() => {});
  if (env(SIGNED_IN_CACHE_FLAG) !== "true") {
    say("skipped-flag-off");
    return ROWS_PASS;
  }
  try {
    const dataVersion = env("RANKING_POOL_VERSION");
    if (!dataVersion) {
      // The version is the entry's data identity AND half its key: without it there is nothing to key on, so an unset
      // version is a bypass, not a miss - and it used to look exactly like one.
      say("skipped-no-data-version");
      return ROWS_PASS;
    }
    if (ctx.tier !== "free" && ctx.tier !== "pro") {
      say("skipped-guest");
      return ROWS_PASS;
    }
    if (!ctx.scope) {
      say("skipped-no-scope");
      return ROWS_PASS;
    }
    const query = new URL(req.url).searchParams;
    if (query.has("id")) {
      say("skipped-id");
      return ROWS_PASS;
    }
    const now = opts.now ?? Date.now;
    const want = { tier: ctx.tier as Tier, dataVersion, schemaVersion: SEARCH_ROWS_SCHEMA_VERSION };
    const key = buildResponseKey({ route: "/api/jobs/search", query, countryScope: countryScope(query), scope: ctx.scope, ...want });
    const redis = opts.redis ?? getRedis({ url: env("UPSTASH_REDIS_REST_URL"), token: env("UPSTASH_REDIS_REST_TOKEN") });
    let hit: RowsEntry | null = null;
    try {
      const body = readValue(await redis.get(key), want, now());
      const parsed = body === null ? null : (JSON.parse(body) as RowsEntry);
      hit = parsed && isRowsEntrySafe(parsed) ? parsed : null;
    } catch {
      hit = null;
    }
    // The stored page for this key, read once and held. It is only ever served after a live read has failed; reading it
    // here costs one Redis GET on a miss and nothing on a hit.
    let staleEntry: RowsEntry | null = null;
    const readStale = async (): Promise<RowsEntry | null> => {
      try {
        const got = readStaleValue(await redis.get(key), want, now());
        if (!got) return null;
        const parsed = JSON.parse(got.body) as RowsEntry;
        return isRowsEntrySafe(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };
    if (hit) {
      say("hit");
      return { hit, store: async () => {}, stale: async () => null, enabled: true };
    }
    staleEntry = await readStale();
    say("miss");
    return {
      hit: null,
      stale: async () => staleEntry,
      enabled: true,
      store: async (e) => {
        try {
          if (!isRowsEntrySafe(e)) {
            // A page the cache refuses on purpose (a short page, a per-user field): named, so it does not read as a
            // write that failed.
            say("miss-not-stored");
            return;
          }
          await redis.set(key, JSON.stringify({ ...want, storedAt: now(), body: JSON.stringify(e) }), { exSeconds: MAX_AGE_SECONDS });
          say("miss-stored");
        } catch {
          // A failed write never touches the response, but it must not look like a plain miss either (23 Dec): a cache
          // whose writes are all failing is a different problem from one whose keys never match.
          say("store-failed");
        }
      },
    };
  } catch {
    say("error");
    return ROWS_PASS;
  }
}
