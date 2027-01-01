/**
 * Shared caches for GET /api/jobs/search, keyed by the full query and the data version.
 *
 * The guest cache that used to live here is gone: /jobs requires a session now (owner, 13 Dec 15:04, "login jaroori
 * he"), so there are no guest requests to serve from a shared entry. What remains is the signed-in cache of
 * user-independent rows (#1152), which the caller decorates per user after the read.
 */
import { filterSignature, KEY_PREFIX } from "@/lib/checklist/sharedCacheContract";
import { getRedis, peekRedisDisabledReason, peekRedisFailure, type RedisAdapter } from "@/lib/cache/redis";
import { isFlagEnabled } from "@/lib/flags/flags";

export const MAX_AGE_SECONDS = 120;
export type Tier = "guest" | "free" | "pro";
export interface ResponseKeyInput { route: string; query: URLSearchParams; tier: Tier; countryScope: string; dataVersion: string; schemaVersion: string; environment?: string }
interface StoredValue { schemaVersion: string; dataVersion: string; tier: Tier; storedAt: number; body: string; headers?: Record<string, string>; originRequestId?: string | null }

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

/**
 * Which deployment wrote an entry (28 Dec 2026). A preview deployment and production must never share these keys: the
 * rows a preview serves can be built from a branch's code, and serving them to production readers for 120 s is exactly
 * the mixing the two environments are separated to prevent. The environment is taken from the branch the build ran on -
 * `main` (or nothing) is production, anything else is that preview - so the key separates them without needing a
 * second store. Existing entries, from before this part existed, simply miss once.
 */
export function environmentScope(branch: string | undefined | null): string {
  const b = (branch || "").trim().toLowerCase();
  if (!b || b === "main" || b === "production") return "prod";
  const safe = b.replace(/[^a-z0-9-]/g, "-").slice(0, 24);
  return safe ? `pv-${safe}` : "prod";
}

export function buildResponseKey(i: ResponseKeyInput): string {
  if (!["guest", "free", "pro"].includes(i.tier)) throw new Error("shared response cache: bad tier");
  return [KEY_PREFIX, "resp", encodeURIComponent(i.route), `t-${i.tier}`, `c-${part("country", i.countryScope)}`, `e-${part("environment", i.environment ?? "prod")}`,
    `dv-${part("dataVersion", i.dataVersion)}`, `sv-${part("schemaVersion", i.schemaVersion)}`, `q-${normaliseQuery(i.query)}`].join(":");
}

/**
 * Why a read came back empty, not only that it did (28 Dec 2026).
 *
 * Three different faults reached the answer as the same word. A stored entry refused for its version, one refused for
 * its age (a writer whose clock is ahead of this isolate's makes `age` negative), and a key that was never written all
 * read as `miss`, so a cache that stores and then cannot read its own entry looks exactly like a cache that is simply
 * cold. Measured on 28 Dec: four identical requests, `miss-stored` every time, GETs of 6-15 ms.
 *
 * The rules are UNCHANGED - this function answers with the same body `readValue` answered with before. A tolerant age
 * check would start serving entries the cache refuses today, which is a correctness change, not a diagnostic.
 */
export type ReadRejection = "absent" | "parse" | "version" | "age-future" | "age-stale";
export type ReadOutcome =
  | { body: string }
  | { body: null; reason: ReadRejection; ageMs?: number };

export function readValueDiagnostic(
  raw: string | null,
  want: { tier: Tier; dataVersion: string; schemaVersion: string },
  now: number,
): ReadOutcome {
  if (!raw) return { body: null, reason: "absent" };
  let v: StoredValue;
  try { v = JSON.parse(raw); } catch { return { body: null, reason: "parse" }; }
  if (!v || typeof v.body !== "string" || v.tier !== want.tier || v.dataVersion !== want.dataVersion || v.schemaVersion !== want.schemaVersion) {
    return { body: null, reason: "version" };
  }
  const age = now - v.storedAt;
  if (!Number.isFinite(age)) return { body: null, reason: "age-stale" };
  // A storedAt in the future is refused, exactly as before. Reported with its size so a clock skew is visible as a
  // skew rather than as a miss.
  if (age < 0) return { body: null, reason: "age-future", ageMs: age };
  if (age >= MAX_AGE_SECONDS * 1000) return { body: null, reason: "age-stale", ageMs: age };
  return { body: v.body };
}

/** Null unless the stored value is for exactly this tier, data version and schema, and younger than the hard max age. */
export function readValue(raw: string | null, want: { tier: Tier; dataVersion: string; schemaVersion: string }, now: number): string | null {
  return readValueDiagnostic(raw, want, now).body;
}

/** Like readValue, but also reports an entry that is past MAX_AGE_SECONDS and still inside STALE_MAX_AGE_SECONDS. Same tier, data version and schema checks. */
export const SIGNED_IN_CACHE_FLAG = "SIGNED_IN_SHARED_CACHE_ENABLED";
export const SEARCH_ROWS_SCHEMA_VERSION = "search-rows-v1";
/** Computed per user after the read. An entry that contains any of these keys anywhere is never stored. */
export const PER_USER_FIELDS = ["matchScore", "matchBreakdown", "scoreRevision", "salary_display", "salary_original", "displayAnswers", "appliedEligibility", "isSaved", "saved", "userId", "user_id"] as const;

export interface RowsEntry { rows: unknown[]; hasNextPage: boolean; nextCursor: string | null; approximateTotalCount: number; totalCountScope: string; pageSize: number }
export interface SignedInRowsCache { hit: RowsEntry | null; store: (e: RowsEntry) => Promise<void> }
const ROWS_PASS: SignedInRowsCache = { hit: null, store: async () => {} };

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
  ctx: { tier: "free" | "pro" | null; eligibilityActive: boolean },
  opts: { redis?: RedisAdapter; now?: () => number; onState?: (state: string) => void } = {},
): Promise<SignedInRowsCache> {
  // What the cache did, reported to the caller so the answer can say it (23 Dec). A silent store failure and a working
  // cache that misses were indistinguishable from outside, which is how a cache that has never served a hit survived a
  // day of investigation: the only trace was a db mark that looked the same either way.
  const say = opts.onState ?? (() => {});
  // The flag is read through the registry, not off the raw string (28 Dec 2026): `SHIP_ON_FLAGS` is how this repo turns
  // a flag on without editing the Pages env map, and a module that compares the variable itself cannot see that list -
  // the cache stayed off with the flag named there, which is the same class of defect as a control that renders and a
  // route that ignores it. An explicit value other than "true" is still the kill switch, and a value the registry does
  // not know how to read falls back to the old comparison rather than throwing on a cache path.
  let flagOn: boolean;
  try {
    flagOn = isFlagEnabled(SIGNED_IN_CACHE_FLAG, { [SIGNED_IN_CACHE_FLAG]: env(SIGNED_IN_CACHE_FLAG) });
  } catch {
    flagOn = env(SIGNED_IN_CACHE_FLAG) === "true";
  }
  if (!flagOn) {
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
    if (ctx.eligibilityActive) {
      say("skipped-eligibility");
      return ROWS_PASS;
    }
    const query = new URL(req.url).searchParams;
    if (query.has("id")) {
      say("skipped-id");
      return ROWS_PASS;
    }
    const now = opts.now ?? Date.now;
    const want = { tier: ctx.tier as Tier, dataVersion, schemaVersion: SEARCH_ROWS_SCHEMA_VERSION };
    const key = buildResponseKey({ route: "/api/jobs/search", query, countryScope: countryScope(query), environment: environmentScope(env("CF_PAGES_BRANCH")), ...want });
    const redis = opts.redis ?? getRedis({ url: env("UPSTASH_REDIS_REST_URL"), token: env("UPSTASH_REDIS_REST_TOKEN") });
    let hit: RowsEntry | null = null;
    // The reason travels with the miss (28 Dec 2026). `miss` alone could not tell an empty key from an entry this
    // isolate refused to read, and the store's own outcome was equally invisible.
    let missReason: string | null = null;
    try {
      const read = readValueDiagnostic(await redis.get(key), want, now());
      if (read.body === null) {
        if (read.reason !== "absent") {
          missReason = `miss-${read.reason}${read.ageMs === undefined ? "" : `-${read.ageMs}`}`;
        }
      } else {
        try {
          const parsed = JSON.parse(read.body) as RowsEntry;
          hit = parsed && isRowsEntrySafe(parsed) ? parsed : null;
          if (!hit) missReason = "miss-unsafe";
        } catch {
          hit = null;
          missReason = "miss-parse";
        }
      }
    } catch {
      // A GUARD RATHER THAN A SIGNAL WITH TODAY'S DATA (29 Dec 2026). The adapter is written so it does not throw:
      // `redis.ts:119-125` makes `set()` `(await call(...)) === "OK"` and `callOutcome` (`:90-105`) swallows every
      // failure, so a GET that fails comes back as `null` and lands on `miss-absent`, not here. What the code
      // guarantees is narrower than "cannot happen": the try below contains `JSON.stringify(...)` and the read above
      // contains `readValueDiagnostic(...)`, and a throw from either would land exactly here. So do not read a desc
      // waiting for `get-failed` - with today's data these paths return rather than throw - and do not read the
      // absence of it as proof the branch is dead.
      hit = null;
      missReason = "get-failed";
    }
    if (hit) {
      say("hit");
      return { hit, store: async () => {} };
    }
    say(missReason ?? "miss");
    return {
      hit: null,
      store: async (e) => {
        try {
          if (!isRowsEntrySafe(e)) {
            // A page the cache refuses on purpose (a short page, a per-user field): named, so it does not read as a
            // write that failed.
            say("miss-not-stored");
            return;
          }
          // The adapter answers with a boolean, and it was being thrown away (28 Dec 2026): a write the store itself
          // reported as failed was announced as `miss-stored`, so "stored" was evidence of no exception rather than of
          // a stored entry. Now the two are different words.
          const stored = await redis.set(key, JSON.stringify({ ...want, storedAt: now(), body: JSON.stringify(e) }), { exSeconds: MAX_AGE_SECONDS });
          if (stored) {
            say("miss-stored");
          } else {
            // Which refusal it was (28 Dec 2026). "store-refused" alone covered a disabled adapter, a bad token, a
            // non-200, a Redis error body and a value the store rejected - and the miss reason was being overwritten by
            // this line, so a read told the reader one of the two things it knew. Both now travel in one desc.
            const why = redis.isEnabled() ? (peekRedisFailure() ?? "returned-not-ok") : (peekRedisDisabledReason() ?? "adapter-noop");
            // Hyphens, never `:` or `|`: every desc goes through `appendServerTiming`, which strips anything outside
            // [A-Za-z0-9 _.-]. The first version of this line used both and the wire would have carried
            // `missstore-refusedredis HTTP 500` - the cause still there, but glued to the word before it.
            say(`${missReason ? `${missReason}-` : ""}store-refused-${why}`);
          }
        } catch {
          // A failed write never touches the response, but it must not look like a plain miss either (23 Dec): a cache
          // whose writes are all failing is a different problem from one whose keys never match.
          //
          // A GUARD RATHER THAN A SIGNAL WITH TODAY'S DATA, and the reason `stored` above is the only signal there is
          // (29 Dec 2026): `redis.ts:119-125` makes `set()` `(await call(...)) === "OK"` and `callOutcome` (`:90-105`)
          // swallows every failure, so a refused write returns `false` and never throws - it is reported as
          // `store-refused` (with its cause in the desc), not here. The accurate limit: this try contains
          // `JSON.stringify(...)`, so a throw from it would reach this branch. With today's data these paths return
          // rather than throw, so a store failure surfaces as `store-refused`; `store-failed` is not reachable today,
          // and that is a statement about today's data, not about the code.
          say("store-failed");
        }
      },
    };
  } catch {
    say("error");
    return ROWS_PASS;
  }
}
