/**
 * Admin runtime overrides for platform switches (Admin panel, founder PDF "kill switches" item).
 *
 * The registered flags in src/lib/flags/flags.ts are environment variables, so changing one means editing the host
 * environment and redeploying. This adds a narrow runtime write path for the switches an operator may need in a
 * hurry: an admin sets a row in public.admin_flag_overrides and the code below applies it within 30 seconds.
 *
 * Rules, all fail-open:
 *  - Only flags on RUNTIME_FLAGS are honoured. A row for any other name is ignored, so this can never quietly
 *    override a build-time or unreviewed flag.
 *  - The environment value is a one-way ceiling. Environment true is a hard kill that no row can cancel. With
 *    environment false, a row may pause and unpause; deleting the row returns to the environment value (off).
 *  - ANY problem reading the table (not applied, network, timeout, bad row) means no override at all. The switch
 *    then behaves exactly as its environment value says, which is today's behavior.
 *  - Reads are cached for 30s per server instance as plain data (no promises held), with an 800ms ceiling, so a
 *    slow database never slows a job request.
 */
import { createClient } from "@supabase/supabase-js";
import { isFlagEnabled } from "@/lib/flags/flags";
import { getRedis } from "@/lib/cache/redis";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

export interface RuntimeFlagDefinition {
  flag: string;
  label: string;
  /** "kill" switches are on when the platform should stop doing something. */
  kind: "kill" | "enable";
  description: string;
}

export const RUNTIME_FLAGS: readonly RuntimeFlagDefinition[] = [
  { flag: "PLATFORM_JOBS_API_PAUSED", label: "Public jobs API paused", kind: "kill",
    description: "Job search and the recommended feed answer 503 with a maintenance message. Signed-in and guest alike. OFF = normal service." },
  { flag: "PLATFORM_SIGNUPS_PAUSED", label: "New signups paused", kind: "kill",
    description: "/api/auth/signup refuses new accounts with 503. Existing accounts can still sign in. OFF = signups open." },
  { flag: "PLATFORM_ONBOARDING_PAUSED", label: "Onboarding paused", kind: "kill",
    description: "/api/onboarding refuses submissions with 503, so a half-finished onboarding can be retried later. OFF = onboarding open." },
  { flag: "PLATFORM_INGEST_PAUSED", label: "Ingestion paused", kind: "kill",
    description: "The scheduled ingest run exits at the start without fetching anything. A run already in progress is not stopped. OFF = ingest runs." },
  { flag: "PUBLIC_EDGE_CACHE_DISABLED", label: "Public edge cache off", kind: "kill",
    description: "Skips the shared edge cache for the public ticker and anonymous stats, so every call recomputes. OFF = cache in use." },
];

export const RUNTIME_FLAG_NAMES: readonly string[] = RUNTIME_FLAGS.map((f) => f.flag);

export const FLAG_OVERRIDES_CACHE_MS = 30_000;
export const FLAG_OVERRIDES_READ_TIMEOUT_MS = 800;
export const FLAG_OVERRIDES_REASON_MAX = 300;

/**
 * Where a flag read got its rows, reported to the jobs routes so the existing `flags` mark can say which of the three
 * it paid for (17 Dec). Three literal values and nothing else: "cache" means a cache answered with no database read,
 * "cache-miss" means the shared copy was consulted and did not answer so the database was read, "db" means the
 * shared copy was never consulted (no backend configured, or a caller that brought its own client).
 *
 * Diagnostic only. It labels a mark that already exists and is reported from the branch that was already taken, so it
 * cannot move a read from one path to another, and a caller that ignores it is unaffected.
 */
export type FlagReadSource = "cache" | "cache-miss" | "db";

let cache: { at: number; value: Map<string, boolean> } | null = null;
/** One read at a time per isolate: concurrent cold requests join it instead of each issuing the query. */
let inflight: Promise<Map<string, boolean>> | null = null;
/** The source of the read currently inflight, so a request that joins it reports the same one. */
let inflightSource: FlagReadSource | null = null;

export function _resetFlagOverridesCache(): void {
  cache = null;
  inflight = null;
  inflightSource = null;
  sharedClient = undefined;
}

/**
 * Called by the admin write path after a row changes, so the shared copy cannot outlive the change.
 *
 * Deletes the shared key rather than writing the new map into it: the next reader then goes to the table, which is the
 * only copy that cannot be wrong, and a malformed or partial write cannot be cached as truth.
 *
 * Returns what happened rather than swallowing it. `enabled: false` means no shared backend is configured (the Noop
 * adapter), so there is nothing to invalidate and nothing can be stale. `ok: false` with `enabled: true` means the
 * delete failed: the stale shared copy can then serve for up to FLAG_OVERRIDES_REDIS_TTL_S, which for a PAUSE is the
 * unsafe direction, so the admin response reports it instead of letting the operator believe the switch landed.
 */
export async function invalidateFlagOverridesShared(): Promise<{ ok: boolean; enabled: boolean }> {
  // The writing isolate drops its own copy first, so a local read right after the write cannot serve the old value.
  cache = null;
  inflight = null;
  const redis = getRedis();
  if (!redis.isEnabled()) return { ok: true, enabled: false };
  try {
    const deleted = await redis.del(FLAG_OVERRIDES_REDIS_KEY);
    return { ok: deleted, enabled: true };
  } catch {
    return { ok: false, enabled: true };
  }
}

export function isRuntimeFlag(flag: string): boolean {
  return RUNTIME_FLAG_NAMES.includes(flag);
}

export function getRuntimeFlag(flag: string): RuntimeFlagDefinition | undefined {
  return RUNTIME_FLAGS.find((f) => f.flag === flag);
}

/** A switch is on/off only. Anything else for a flag outside the allowlist is not acceptable. */
export function validateOverride(flag: string, raw: unknown): boolean | undefined {
  if (!isRuntimeFlag(flag)) return undefined;
  return typeof raw === "boolean" ? raw : undefined;
}

export function cleanReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.replace(/\s+/g, " ").trim();
  return t.length > 0 && t.length <= FLAG_OVERRIDES_REASON_MAX ? t : undefined;
}

/**
 * The client used when a call site does not pass one. Built once per isolate and reused: this used to construct a
 * supabase-js client on every call, which is setup work on the hot path of every job request (15 Dec).
 * Tests inject their own client; VITEST keeps the default path offline. No service key reads as "no override".
 */
let sharedClient: any;
function defaultClient(): any {
  if (sharedClient !== undefined) return sharedClient;
  try {
    if (process.env.VITEST) {
      sharedClient = null;
      return null;
    }
    const url = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL");
    const key = readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) {
      sharedClient = null;
      return null;
    }
    sharedClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    sharedClient = null;
  }
  return sharedClient;
}

/**
 * The flag rows, cached for the whole deployment rather than for one isolate.
 *
 * Without a shared copy, the first request in every new isolate paid a full round trip to the database before it
 * could answer: measured 15 Dec at 345ms in the browser and 0.9-1.7s from an independent client, on a route whose
 * own handler reported 5-7ms. The shared copy is the managed Redis this codebase already runs for the pool cache and
 * the rate limits, under a key of its own.
 *
 * Why not the Cache API (caches.default): that is one namespace shared with the public payload cache, and the only
 * thing separating a flag blob from a request payload would be the shape of a key. A key on the site's host is a URL
 * a real request can ask for, so a cached flag blob could one day be answered to that request; a key off the zone is
 * not one the Cache API reliably stores. A separate store with an explicit key has neither problem, and a test that
 * measured "the first entry in the cache" is what made the collision visible.
 *
 * The 300s TTL is NOT the staleness ceiling: the per-isolate cache (FLAG_OVERRIDES_CACHE_MS = 30s) is, and it is
 * unchanged. The shared copy exists only to keep a COLD isolate off the database, so its TTL should be long, and the
 * admin write path deletes it on every change (invalidateFlagOverridesShared below). The old 30s TTL made the shared
 * copy expire as often as the local one, so a cold isolate paid a Redis miss plus a database read plus a SET for a
 * value that changes almost never: measured live 17 Dec, 9 of 30 requests paid 247-1152ms in the `flags` mark.
 * If the delete on the write path fails, the stale shared copy can serve for up to this TTL, so the admin answer says
 * whether the invalidation landed instead of assuming it.
 * A miss, a malformed entry, a disabled adapter or any error falls through to the database read: this is a shortcut,
 * never an assumption, and it can never report "not paused" for rows nobody read.
 */
export const FLAG_OVERRIDES_REDIS_KEY = "cm:flags:overrides:v1";
export const FLAG_OVERRIDES_REDIS_TTL_S = 300;

async function readOverridesFromSharedCache(): Promise<Map<string, boolean> | null> {
  try {
    const raw = await getRedis().get(FLAG_OVERRIDES_REDIS_KEY);
    if (!raw) return null;
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return null;
    const value = new Map<string, boolean>();
    for (const row of rows) {
      const flag = String(row?.flag ?? "");
      const on = validateOverride(flag, row?.enabled);
      if (on !== undefined) value.set(flag, on);
    }
    return value;
  } catch {
    return null;
  }
}

function writeOverridesToSharedCache(value: Map<string, boolean>): void {
  try {
    const body = JSON.stringify(Array.from(value, ([flag, enabled]) => ({ flag, enabled })));
    void getRedis().set(FLAG_OVERRIDES_REDIS_KEY, body, { exSeconds: FLAG_OVERRIDES_REDIS_TTL_S }).catch(() => {});
  } catch {
    /* A cache that refuses the write costs the next isolate one database read, which is today's behaviour. */
  }
}

/**
 * Reads the override rows. Never throws; any failure yields an empty map (environment values apply). Cached 30s.
 *
 * A caller that passes its own client (the tests, the admin surface) reads the database directly, exactly as
 * before. A caller that does not goes through the shared cache first, then the database with the shared client, and
 * concurrent callers in one isolate share a single read.
 */
export async function loadFlagOverrides(
  client?: any,
  now: number = Date.now(),
  onSource?: (source: FlagReadSource) => void,
): Promise<Map<string, boolean>> {
  if (cache && now - cache.at < FLAG_OVERRIDES_CACHE_MS && now >= cache.at) {
    onSource?.("cache");
    return cache.value;
  }
  if (client !== undefined) {
    onSource?.("db");
    return readOverridesFromDb(client, now);
  }
  if (!inflight) {
    inflightSource = null;
    inflight = readOverridesShared(now, (source) => {
      inflightSource = source;
    }).finally(() => {
      inflight = null;
    });
  }
  const value = await inflight;
  // Reported after the await rather than from inside the read, so a request that joined another request's read says
  // what that read did, which is what its own `flags` mark actually waited for.
  onSource?.(inflightSource ?? "cache-miss");
  return value;
}

/** The shared cache, then the database, then the cache fill. Only reached on a miss. */
async function readOverridesShared(
  now: number,
  onSource?: (source: FlagReadSource) => void,
): Promise<Map<string, boolean>> {
  const local = await readOverridesFromSharedCache();
  if (local) {
    cache = { at: now, value: local };
    onSource?.("cache");
    return local;
  }
  // Labelled after the fact, so the fall-through itself is untouched: a configured backend that did not answer is a
  // miss, and an unconfigured one never consulted anything.
  onSource?.(getRedis().isEnabled() ? "cache-miss" : "db");
  return readOverridesFromDb(defaultClient(), now);
}

/** Reads the override rows from the database. Never throws; any failure yields an empty map. */
async function readOverridesFromDb(client: any, now: number): Promise<Map<string, boolean>> {
  const value = new Map<string, boolean>();
  try {
    const db = client;
    if (db && typeof db.from === "function") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const res: any = await Promise.race([
        db.from("admin_flag_overrides").select("flag,enabled"),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: "timeout" } }), FLAG_OVERRIDES_READ_TIMEOUT_MS); }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      const rows = res && !res.error && Array.isArray(res.data) ? res.data : [];
      for (const r of rows) {
        const flag = String(r?.flag ?? "");
        const on = validateOverride(flag, r?.enabled);
        if (on !== undefined) value.set(flag, on);
      }
    }
  } catch {
    value.clear();
  }
  cache = { at: now, value };
  // Whoever read the database fills the shared copy, so the next cold isolate in any colo does not repeat it.
  writeOverridesToSharedCache(value);
  return value;
}

/**
 * Environment is a one-way ceiling: env true wins outright, so no row can cancel an environment kill switch. With env
 * false an allowlisted flag follows its row (pause or unpause), and no row means the environment value (off).
 */
export function resolveFlag(flag: string, envOn: boolean, overrides: Map<string, boolean>): boolean {
  if (envOn) return true;
  if (!isRuntimeFlag(flag)) return false;
  return overrides.get(flag) === true;
}

function envFlagValue(flag: string): boolean {
  try {
    return isFlagEnabled(flag);
  } catch {
    return false;
  }
}

/**
 * The flag's value when this isolate can answer without a read, otherwise null (1 Jan 2027). For a caller deciding
 * whether to start other work beside the read; `runtimeFlagOn` is still the call that decides.
 */
export function runtimeFlagKnown(flag: string, now: number = Date.now()): boolean | null {
  const envOn = envFlagValue(flag);
  if (envOn || !isRuntimeFlag(flag)) return envOn;
  return cache && now - cache.at < FLAG_OVERRIDES_CACHE_MS && now >= cache.at ? resolveFlag(flag, envOn, cache.value) : null;
}

/**
 * The one call a switch site needs: the flag's effective value (environment, then an admin override if there is one).
 * Never throws; a failure means the environment value, which is the pre-existing behavior.
 */
export async function runtimeFlagOn(
  flag: string,
  opts: { client?: any; envOn?: boolean; now?: number; onSource?: (source: FlagReadSource) => void } = {},
): Promise<boolean> {
  const envOn = opts.envOn === undefined ? envFlagValue(flag) : opts.envOn;
  if (!isRuntimeFlag(flag)) return envOn;
  try {
    const overrides = await loadFlagOverrides(opts.client, opts.now, opts.onSource);
    return resolveFlag(flag, envOn, overrides);
  } catch {
    return envOn;
  }
}
