import { createClient } from "@supabase/supabase-js";
import { rpcWithRetry } from "../db/rpcRetry";

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "api/sharedRateLimit" } });

/**
 * Shared rate limiting backed by Supabase (public.check_rate_limit RPC),
 * with strict fail-closed enforcement for costly AI operations and
 * in-memory fallback permitted ONLY for cheap public read endpoints.
 *
 * Schema: reports/rate_limit_table.sql - applied by the owner in Supabase.
 * On Edge/serverless, in-memory counters reset per isolate, so the shared
 * store is what makes the limit real across instances.
 */

let rlClient: any = null;

export function _resetRateLimitClient() {
  rlClient = null;
}

export function getRateLimitClient(clientOverride?: any, envOverrides?: Record<string, any>) {
  if (clientOverride) return clientOverride;
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockRateLimitClient !== undefined) {
    return (globalThis as any).__mockRateLimitClient;
  }
  if (rlClient) return rlClient;
  const url =
    (envOverrides && (envOverrides["NEXT_PUBLIC_SUPABASE_URL"] || envOverrides["SUPABASE_URL"])) ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;
  const key =
    (envOverrides && (envOverrides["SUPABASE_SERVICE_ROLE_KEY"] || envOverrides["SUPABASE_SERVICE_KEY"])) ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) return null;
  rlClient = createClient(url, key, { auth: { persistSession: false } });
  return rlClient;
}

export interface SharedLimitResult {
  allowed: boolean;
  retryAfter: number;
  currentCount: number;
  source: "shared" | "memory" | "unavailable";
}

export interface CheckSharedRateLimitOptions {
  failClosed?: boolean;
  client?: any;
  env?: Record<string, any>;
}

const ALERT_DEDUPE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes

/**
 * How long `check_rate_limit` may take before the request stops waiting for it (24 Dec).
 *
 * The function itself is a single-row primary-key upsert, so its own work is single-digit milliseconds; measured on the
 * owner's page it took 1440ms warm and 5545ms cold, because the RPC needs a second connection while the feed query is
 * holding one, on the same pooler. `ratelimit;dur` on that read was 5545 of a 6500ms deadline, and 1581ms of it was on
 * the critical path after the pool had already returned - which is the difference between the page ranking and the page
 * falling back to floor-scored rows.
 *
 * A store that is too slow to answer is the same failure as a store that answers with an error, and this module already
 * falls through to the caller's in-memory limiter when that happens. It simply never covered slowness: only an error or
 * an empty payload triggered the fallback, so a slow store was waited out indefinitely. This constant closes that gap
 * rather than adding a new behaviour - the limit is exactly as strict as it was on the healthy path, and while the store
 * is slow each isolate enforces its own count, which is already what happens today on a store error.
 */
export const RATE_LIMIT_RPC_TIMEOUT_MS = 250;
const alertDedupeStore = new Map<string, number>();
const fallbackWarnDedupeStore = new Map<string, number>();

export function _resetRateLimitAlertStores() {
  alertDedupeStore.clear();
  fallbackWarnDedupeStore.clear();
}

export function _getAlertDedupeStore(): Map<string, number> {
  return alertDedupeStore;
}

export function _getFallbackWarnDedupeStore(): Map<string, number> {
  return fallbackWarnDedupeStore;
}

export function getKeyClass(key: string): string {
  if (key.startsWith("ai:ip")) return "ai:ip";
  if (key.startsWith("ai:user")) return "ai:user";
  if (key.startsWith("search")) return "search";
  if (key.startsWith("track")) return "track";
  if (key.startsWith("stats")) return "stats";
  if (key.startsWith("ticker")) return "ticker";
  if (key.startsWith("early_access") || key.startsWith("early-access")) return "early_access";

  const parts = key.split(":");
  if (parts.length >= 2 && !/^\d+\.\d+\.\d+\.\d+$/.test(parts[1]) && !parts[1].includes(".")) {
    return `${parts[0]}:${parts[1]}`;
  }
  return parts[0] || "general";
}

function notifySentryIfInitialized(message: string, extra?: Record<string, any>) {
  try {
    const mock = (globalThis as any).__mockSentry;
    if (mock && typeof mock.captureMessage === "function") {
      mock.captureMessage(message, { level: "error", extra });
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Sentry = require("@sentry/nextjs");
    if (typeof Sentry?.getClient === "function" && Sentry.getClient()) {
      Sentry.captureMessage(message, {
        level: "error",
        extra,
      });
    }
  } catch {
    // Sentry not initialized or not supported in this runtime; safe no-op
  }
}

function recordSharedStoreFailure(
  key: string,
  reason: string,
  details?: any,
  // A slow store is not a down store (24 Dec). The state is recorded either way, so a caller can still see that the
  // shared store did not answer, but only a real failure raises the alert: `[RATE-LIMIT-SHARED-STORE-DOWN]` has to keep
  // meaning what it says, or a continuous slow spell buries the one outage it exists to catch.
  options?: { alert?: boolean },
) {
  const keyClass = getKeyClass(key);
  const now = Date.now();
  const lastAlert = alertDedupeStore.get(keyClass) || 0;

  if (now - lastAlert >= ALERT_DEDUPE_WINDOW_MS) {
    alertDedupeStore.set(keyClass, now);
    const msg = `[RATE-LIMIT-SHARED-STORE-DOWN] Shared rate limit store failure (${reason}) for key class '${keyClass}' (key: '${key}')`;
    if (options?.alert === false) {
      log.warn(msg, { detail: details !== undefined ? details : "", alerted: false });
    } else {
      log.error(msg, { detail: details !== undefined ? details : "" });
      notifySentryIfInitialized(msg, { key, keyClass, reason, details: details ? String(details) : undefined });
    }
  }
}

function warnMemoryFallback(key: string) {
  const route = getKeyClass(key);
  const now = Date.now();
  const lastWarn = fallbackWarnDedupeStore.get(route) || 0;

  if (now - lastWarn >= ALERT_DEDUPE_WINDOW_MS) {
    fallbackWarnDedupeStore.set(route, now);
    log.warn(`[RATE-LIMIT-MEMORY-FALLBACK] Shared store down; falling back to in-memory rate limiting for route '${route}'. Permitted only for cheap public read endpoints (search, track, stats, ticker, early-access) and the auth-gated account export/delete endpoints.`);
  }
}

export async function checkSharedRateLimitStrict(
  key: string,
  maxRequests: number,
  windowSeconds: number,
  options?: Omit<CheckSharedRateLimitOptions, "failClosed">
): Promise<SharedLimitResult> {
  return checkSharedRateLimit(key, maxRequests, windowSeconds, undefined, {
    ...options,
    failClosed: true,
  });
}

export async function checkSharedRateLimit(
  key: string,
  maxRequests: number,
  windowSeconds: number,
  memoryFallback?: () => { allowed: boolean; retryAfter: number; currentCount: number },
  options?: CheckSharedRateLimitOptions
): Promise<SharedLimitResult> {
  const isStrict = Boolean(options?.failClosed || !memoryFallback);
  const client = getRateLimitClient(options?.client, options?.env);

  if (!client) {
    recordSharedStoreFailure(key, "client_unconfigured", "Supabase client unconfigured or missing credentials");
    if (isStrict) {
      return {
        allowed: false,
        retryAfter: 30,
        currentCount: 0,
        source: "unavailable",
      };
    }
  } else {
    const rpcStartedAt = Date.now();
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    try {
      // One call, raced against a budget. The losing branch is left to settle on its own with a catch attached, so a
      // late rejection can never surface as an unhandled rejection after the response has already gone out.
      const call = rpcWithRetry(() => client.rpc("check_rate_limit", {
        p_key: key,
        p_max_requests: maxRequests,
        p_window_seconds: windowSeconds,
      }));
      const raced = await Promise.race([
        call.then((result: any) => ({ kind: "settled" as const, result })),
        new Promise<{ kind: "timeout" }>((resolve) => {
          timeoutHandle = setTimeout(() => resolve({ kind: "timeout" }), RATE_LIMIT_RPC_TIMEOUT_MS);
        }),
      ]);

      if (raced.kind === "timeout") {
        call.catch(() => {});
        const elapsedMs = Date.now() - rpcStartedAt;
        // Named for what it is and carrying the elapsed time: how often this fires is itself the measurement, and a
        // store that is merely slow must not be reported to the caller as a broken one.
        recordSharedStoreFailure(
          key,
          "rpc_timeout",
          `check_rate_limit did not answer within ${RATE_LIMIT_RPC_TIMEOUT_MS}ms (elapsed ${elapsedMs}ms)`,
          { alert: false },
        );
        log.warn("[rate-limit] check_rate_limit timed out, falling back to the local counter", {
          keyClass: getKeyClass(key),
          budgetMs: RATE_LIMIT_RPC_TIMEOUT_MS,
          elapsedMs,
        });
      }

      const { data, error } = raced.kind === "settled" ? raced.result : { data: null, error: null };

      if (raced.kind === "timeout") {
        // Nothing else to read: the fallback below is the answer.
      } else if (error) {
        recordSharedStoreFailure(key, "rpc_error", error);
      } else if (!data) {
        recordSharedStoreFailure(key, "empty_payload", "check_rate_limit RPC returned empty data");
      } else {
        const row = Array.isArray(data) ? data[0] : data;
        if (row && typeof row.allowed === "boolean") {
          return {
            allowed: row.allowed,
            retryAfter: row.retry_after ?? 0,
            currentCount: row.current_count ?? 0,
            source: "shared",
          };
        }
        recordSharedStoreFailure(key, "malformed_payload", data);
      }
    } catch (err) {
      recordSharedStoreFailure(key, "rpc_exception", err);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  // If we reach here, shared store is unavailable or failed
  if (isStrict) {
    return {
      allowed: false,
      retryAfter: 30,
      currentCount: 0,
      source: "unavailable",
    };
  }

  // PERMITTED FALLBACK USERS:
  // In-memory fallback is strictly reserved ONLY for cheap public read endpoints:
  // - /api/jobs/search (`search:ip:*`)
  // - /api/track (`track:ip:*`)
  // - /api/stats (`stats:ip:*`)
  // - /api/ticker (`ticker:ip:*`)
  // - /api/early-access (`early_access:ip:*`)
  // - /api/account/export (`account_export:user:*`) - auth-gated, user-keyed
  // - /api/account/delete (`account_delete:user:*`) - auth-gated, user-keyed
  // All costly/AI operations (e.g. /api/ai per-IP and per-user) MUST use checkSharedRateLimitStrict() / failClosed: true.
  if (!memoryFallback) {
    return {
      allowed: false,
      retryAfter: 30,
      currentCount: 0,
      source: "unavailable",
    };
  }

  warnMemoryFallback(key);
  return { ...memoryFallback(), source: "memory" };
}

export interface SharedPeekResult {
  count: number;
  expiresAt: string | null;
  source: "shared";
}

/**
 * Read-only peek at a shared counter: a plain SELECT on
 * public.rate_limits through the service-role client (migration
 * 20261020 grants service_role SELECT). Never increments, so it is safe
 * for lock-state checks that run on EVERY request. Returns null when the
 * store is unavailable or errors (callers fail open); an absent or
 * expired row is a definitive count of 0.
 */
/**
 * Peek tuning: a read-only check runs on EVERY admin request, so a slow or
 * unreachable store must not stall request processing. PostgREST GETs against
 * an unreachable host can take ~7s to fail (vs ~30ms for RPC POSTs), so the
 * peek is hard-capped at PEEK_TIMEOUT_MS and repeated failures open a
 * PEEK_FAILURE_COOLDOWN_MS circuit that short-circuits to fail-open null.
 * Same fail-open policy the incrementing check already had on store errors.
 */
export const PEEK_TIMEOUT_MS = 2500;
export const PEEK_FAILURE_COOLDOWN_MS = 60 * 1000;

let peekDownUntil = 0;

export function _resetSharedPeekCircuitForTesting(): void {
  peekDownUntil = 0;
}

export async function peekSharedRateLimitCount(
  key: string,
  options?: { client?: any; env?: Record<string, any>; timeoutMs?: number }
): Promise<SharedPeekResult | null> {
  if (Date.now() < peekDownUntil) return null;
  const client = getRateLimitClient(options?.client, options?.env);
  if (!client) return null;
  const timeoutMs = options?.timeoutMs ?? PEEK_TIMEOUT_MS;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = client
      .from("rate_limits")
      .select("count, expires_at")
      .eq("key", key)
      .maybeSingle();
    const { data, error } = await Promise.race([
      Promise.resolve(query),
      new Promise<{ data: null; error: Error }>((resolve) => {
        timeout = setTimeout(
          () => resolve({ data: null, error: new Error("peek_timeout") }),
          timeoutMs
        );
      }),
    ]);
    if (timeout) clearTimeout(timeout);
    if (error) {
      peekDownUntil = Date.now() + PEEK_FAILURE_COOLDOWN_MS;
      return null;
    }
    peekDownUntil = 0;
    if (!data) return { count: 0, expiresAt: null, source: "shared" };
    if (new Date(data.expires_at).getTime() <= Date.now()) {
      return { count: 0, expiresAt: data.expires_at, source: "shared" };
    }
    return { count: data.count, expiresAt: data.expires_at, source: "shared" };
  } catch {
    if (timeout) clearTimeout(timeout);
    peekDownUntil = Date.now() + PEEK_FAILURE_COOLDOWN_MS;
    return null;
  }
}

export const SEARCH_RATE_LIMIT = {
  maxRequests: 60,
  windowSeconds: 60,
};

/**
 * The budget for the two endpoints the feed page fans out on: /api/jobs/recommended and /api/jobs/search.
 *
 * Why this is not SEARCH_RATE_LIMIT's 60. Measured on live, 13 Dec, from one IP: 58 of 70 rapid feed requests
 * answered 200 and the first 429 landed at request 59, so the cap was exactly the configured 60 per minute. A
 * reader reaches it without trying - the endless list fires one page request per scroll step, and scrolling the
 * feed hard produced 15 page requests in 20 seconds (45/min) before the 1-3 calls a page load already makes and
 * before the client's own single retry. At 60/min that is a reader, not a scraper, and the 429 is what turns into
 * "the feed is slow again".
 *
 * 180 is 4x the measured reader rate, so a fast scroll plus retries fits with room, while a scraper is still
 * bounded to 180 feed pages a minute per IP (about 4,500 rows). The key stays per endpoint (`search:ip:`,
 * `recommended:ip:`), so these two do not share a bucket with each other or with the cheap suggestion routes.
 */
export const FEED_RATE_LIMIT = {
  maxRequests: 180,
  windowSeconds: 60,
};

/** /api/events keeps its own budget; the track limits below are the feed's page-view traffic. */
export const TRACK_RATE_LIMIT = {
  maxRequests: 30,
  windowSeconds: 60,
};

/**
 * One page load fires up to six /api/track requests: one page view plus one web-vitals beacon per metric
 * (LCP, INP, CLS, TTFB, FCP), measured 3-4 in the wild. At 30/min that is five page loads a minute for a whole
 * address, so one office NAT, one carrier NAT, two tabs or one crawler starved everyone behind it and analytics
 * were dropped silently.
 *
 * 120/min is twenty page loads a minute for one client - faster than a person can click - with room for SPA
 * transitions and a retry, and it is still a bound.
 */
export const TRACK_CLIENT_RATE_LIMIT = {
  maxRequests: 120,
  windowSeconds: 60,
};

/**
 * Ceiling for a whole address, applied to signed-in traffic whose client bucket is a session hash. A NAT of
 * twenty signed-in people browsing flat out is well under this; a script rotating tokens is not.
 */
export const TRACK_IP_CEILING_RATE_LIMIT = {
  maxRequests: 600,
  windowSeconds: 60,
};

/**
 * Requests that arrived with no IP header at all (the "anonymous-client" fallback). Cloudflare and Netlify both
 * always set one, so this should be near-zero traffic: a real bucket rather than no bucket, because unlimited
 * writes are the worse failure, but a warn log when it is used so a header rename cannot silently pool everyone.
 */
export const TRACK_UNIDENTIFIED_RATE_LIMIT = {
  maxRequests: 120,
  windowSeconds: 60,
};

export const EARLY_ACCESS_RATE_LIMIT = {
  maxRequests: 5,
  windowSeconds: 60,
};

export const searchRateLimitStore = new Map<string, { count: number; resetAt: number }>();
export const trackRateLimitStore = new Map<string, { count: number; resetAt: number }>();
export const ACCOUNT_EXPORT_RATE_LIMIT = {
  maxRequests: 5,
  windowSeconds: 3600,
};

export const ACCOUNT_DELETE_RATE_LIMIT = {
  maxRequests: 5,
  windowSeconds: 3600,
};

export const earlyAccessRateLimitStore = new Map<string, { count: number; resetAt: number }>();
export const accountExportRateLimitStore = new Map<string, { count: number; resetAt: number }>();
export const accountDeleteRateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function _resetSearchRateLimitStore() {
  searchRateLimitStore.clear();
}

export function _resetTrackRateLimitStore() {
  trackRateLimitStore.clear();
}

export function _resetEarlyAccessRateLimitStore() {
  earlyAccessRateLimitStore.clear();
}

export const STATS_RATE_LIMIT = {
  maxRequests: 60,
  windowSeconds: 60,
};

export const statsRateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function _resetStatsRateLimitStore() {
  statsRateLimitStore.clear();
}

export const TICKER_RATE_LIMIT = {
  maxRequests: 60,
  windowSeconds: 60,
};

export const tickerRateLimitStore = new Map<string, { count: number; resetAt: number }>();

export function _resetTickerRateLimitStore() {
  tickerRateLimitStore.clear();
}
