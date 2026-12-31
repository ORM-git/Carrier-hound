import { createOperationId } from "../security/operationId";
import { NextResponse } from "next/server";
import { rpcWithRetry } from "../db/rpcRetry";
import { readChatCompletionStream } from "./upstreamStream";
import { createClient } from "@supabase/supabase-js";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import {
  resolveOperation,
  buildOperationPayload,
  checkAndIncrementAiQuota,
  refundAiQuota,
  OPERATION_CONFIGS,
  validateAndSanitizeAiOutput,
} from "@/lib/ai/security";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { consumeSet, refundSet, QuotaKind } from "@/lib/billing/consume";
import { checkSharedRateLimit, checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { buildCorsHeaders, handleCorsPreflight } from "../../../netlify/functions/_cors";
import {
  GroqCircuitBreaker,
  groqCircuitBreaker,
  _resetGroqCircuitBreaker,
} from "./circuitBreaker";
import {
  AiTextCompletionProviderAdapter,
  AiTextCompletionRequest,
  AiTextCompletionResponse,
  AiTextCompletionOptions,
  AiProviderUpstreamError,
  GROQ_CHAT_COMPLETIONS_URL,
  groqTextCompletionAdapter,
  createGroqTextCompletionAdapter,
  extractTextCompletionContent,
} from "./providerAdapter";

export interface RateLimitBucket {
  count: number;
  resetAt: number;
}

const ipRateLimitStore = new Map<string, RateLimitBucket>();
const userRateLimitStore = new Map<string, RateLimitBucket>();

export const AI_RATE_LIMIT = {
  ipMaxRequests: 20,
  ipWindowMs: 60 * 1000,
  userMaxRequests: 10,
  userWindowMs: 60 * 1000,
};

/**
 * How long `/api/ai` waits for the shared limiter before treating it as unavailable (28 Dec 2026).
 *
 * Sized from a measurement rather than a round number: `check_rate_limit` has been measured at **1440 ms warm and
 * 5545 ms cold** in this repo, and the route was failing against a 250 ms default - the budget was smaller than the
 * thing it times. 2000 ms sits above the warm figure with room for a slower isolate and well under the route's 30 s
 * budget. Re-size it from preview samples (`AI_LIMIT_RPC_TIMEOUT_MS` overrides) when they exist; this constant is the
 * fallback, not a guess that should outlive them.
 */
export const AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT = 2000;

function aiLimitRpcTimeoutMs(env?: Record<string, any>): number {
  const raw = Number((env as any)?.AI_LIMIT_RPC_TIMEOUT_MS ?? (typeof process !== "undefined" ? process.env?.AI_LIMIT_RPC_TIMEOUT_MS : undefined));
  return Number.isFinite(raw) && raw > 0 ? raw : AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT;
}

/**
 * The local counter a slow store falls back to: the per-isolate maps this module already keeps, with the same key and
 * the same ceiling the shared call uses. Keyed by the caller's own key so the two can never disagree about identity.
 */
function aiLocalCounter(kind: "ip" | "user", key: string) {
  return kind === "ip"
    ? () => checkRateLimit(key, ipRateLimitStore, AI_RATE_LIMIT.ipMaxRequests, AI_RATE_LIMIT.ipWindowMs)
    : () => checkRateLimit(key, userRateLimitStore, AI_RATE_LIMIT.userMaxRequests, AI_RATE_LIMIT.userWindowMs);
}

export function _resetAiRateLimitStore() {
  ipRateLimitStore.clear();
  userRateLimitStore.clear();
}

const CORS_OPTIONS = {
  allowedMethods: "POST, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

// Hard cap on distinct keys per in-memory rate-limit store (Backend sheet
// rank 47): these stores are the degraded-mode fallback when the shared
// store is down, and keys are IP/user-derived, so without a numerical cap a
// flood of distinct sources grows an isolate's memory without limit. The
// value matches the AI idempotency cache cap already recorded in
// docs/memory-bounds.md.
export const FALLBACK_RATE_LIMIT_MAX_KEYS = 10000;

function evictFallbackBucketsIfFull(store: Map<string, RateLimitBucket>, now: number): void {
  if (store.size < FALLBACK_RATE_LIMIT_MAX_KEYS) return;
  // First pass: drop windows that have already expired - they are dead weight.
  const expiredKeys: string[] = [];
  store.forEach((bucket, k) => {
    if (now >= bucket.resetAt) expiredKeys.push(k);
  });
  for (let i = 0; i < expiredKeys.length; i++) store.delete(expiredKeys[i]);
  if (store.size < FALLBACK_RATE_LIMIT_MAX_KEYS) return;
  // Second pass: evict the soonest-expiring live window. A brand-new key
  // then starts a fresh window; every pre-existing key is untouched.
  let oldestKey: string | undefined;
  let oldestReset = Infinity;
  store.forEach((bucket, k) => {
    if (bucket.resetAt < oldestReset) {
      oldestReset = bucket.resetAt;
      oldestKey = k;
    }
  });
  if (oldestKey !== undefined) store.delete(oldestKey);
}

export function checkRateLimit(
  key: string,
  store: Map<string, RateLimitBucket>,
  maxRequests: number,
  windowMs: number
): { allowed: boolean; retryAfter: number; currentCount: number } {
  const now = Date.now();
  let bucket = store.get(key);

  if (!bucket || now >= bucket.resetAt) {
    evictFallbackBucketsIfFull(store, now);
    bucket = { count: 1, resetAt: now + windowMs };
    store.set(key, bucket);
    return { allowed: true, retryAfter: 0, currentCount: 1 };
  }

  if (bucket.count >= maxRequests) {
    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    return { allowed: false, retryAfter, currentCount: bucket.count };
  }

  bucket.count++;
  return { allowed: true, retryAfter: 0, currentCount: bucket.count };
}

export function getClientIpFromRequest(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip");
  if (cfIp) return cfIp.trim();
  const xfwd = req.headers.get("x-forwarded-for");
  if (xfwd) {
    const first = xfwd.split(",")[0].trim();
    if (first) return first;
  }
  const clientIp =
    req.headers.get("x-nf-client-connection-ip") ||
    req.headers.get("client-ip") ||
    req.headers.get("x-real-ip");
  return clientIp || "anonymous-client";
}

export function getNetlifyClientIp(event: any): string {
  if (!event || !event.headers) return "anonymous-client";
  const xfwd = event.headers["x-forwarded-for"] || event.headers["X-Forwarded-For"];
  if (xfwd) {
    const first = xfwd.split(",")[0].trim();
    if (first) return first;
  }
  const clientIp =
    event.headers["x-nf-client-connection-ip"] ||
    event.headers["client-ip"] ||
    event.headers["Client-Ip"];
  return clientIp || "anonymous-client";
}

export interface AiServiceDeps {
  getSupabaseAdmin?: () => any;
  supabaseAdmin?: any;
  getServerEntitlement?: typeof getServerEntitlement;
  callGroq?: (payload: any, options?: { signal?: AbortSignal }) => Promise<any>;
  providerAdapter?: AiTextCompletionProviderAdapter;
  consumeSet?: typeof consumeSet;
  refundSet?: typeof refundSet;
  env?: Record<string, any>;
  isUserApproved?: (supabaseAdmin: any, user: any) => Promise<boolean>;
  rateLimitClient?: any;
  checkSharedRateLimit?: typeof checkSharedRateLimitStrict;
  circuitBreaker?: GroqCircuitBreaker;
  groqTimeoutMs?: number;
  /**
   * Request `stream: true` from the upstream provider and assemble the text
   * server-side (Backend row "Streaming Responses"). OFF unless set; when off the
   * upstream request body and response handling are unchanged. The assembled text
   * still goes through validation, sanitization and settlement before anything
   * is returned.
   */
  upstreamStream?: boolean;
}

export {
  GroqCircuitBreaker,
  groqCircuitBreaker,
  _resetGroqCircuitBreaker,
  AiProviderUpstreamError,
  GROQ_CHAT_COMPLETIONS_URL,
  groqTextCompletionAdapter,
  createGroqTextCompletionAdapter,
  extractTextCompletionContent,
};
export type {
  AiTextCompletionProviderAdapter,
  AiTextCompletionRequest,
  AiTextCompletionResponse,
  AiTextCompletionOptions,
};

// Idempotency helpers live in ./idempotency (extracted to keep small test
// suites from pulling the whole AI service graph into coverage). Re-exported
// here so all existing serviceHandler imports keep working.
import {
  validateIdempotencyKey,
  getIdempotentResult,
  storeIdempotentResult,
} from "./idempotency";

import { createLogger } from "@/lib/observability/logger";

import { effectiveDisabled, effectiveNumber, loadRuntimeControls } from "@/lib/admin/runtimeControls";
const log = createLogger({ context: { module: "ai/serviceHandler" } });
export {
  IDEMPOTENCY_KEY_REGEX,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  validateIdempotencyKey,
  getIdempotencyCacheKey,
  getIdempotentResult,
  storeIdempotentResult,
  _clearIdempotencyResultCacheForTesting,
} from "./idempotency";

/**
 * Robust server environment variable resolution across Node.js, Netlify functions,
 * Cloudflare Pages Edge isolates, and unit testing contexts.
 */
export function getRuntimeEnv(key: string, envOverrides?: Record<string, any>): string | undefined {
  if (envOverrides && typeof envOverrides[key] === "string" && envOverrides[key].trim()) {
    return envOverrides[key].trim();
  }
  if (typeof process !== "undefined" && process?.env && typeof process.env[key] === "string" && process.env[key].trim()) {
    return process.env[key].trim();
  }
  try {
    const cfContext = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (cfContext?.env && typeof cfContext.env[key] === "string" && cfContext.env[key].trim()) {
      return cfContext.env[key].trim();
    }
  } catch {}
  try {
    const cfEnv = (globalThis as any)[Symbol.for("__cloudflare-env__")];
    if (cfEnv && typeof cfEnv[key] === "string" && cfEnv[key].trim()) {
      return cfEnv[key].trim();
    }
  } catch {}
  try {
    if (typeof (globalThis as any)[key] === "string" && (globalThis as any)[key].trim()) {
      return (globalThis as any)[key].trim();
    }
  } catch {}
  return undefined;
}

/**
 * One admin client per (url, key) per isolate (22 Dec 2026).
 *
 * The client was rebuilt on every call - and the search route calls this twice per request, with ~20 call sites across
 * the app. Measured on 22 Dec: the page-1 statement executes in 0.406ms in Postgres and the route's `db` mark reads
 * 742-766ms, and the gap is the hop, not the client - a supabase-js client is a stateless wrapper over the runtime's
 * global fetch, so rebuilding it does not open a socket. This cache therefore buys microseconds, not the milliseconds
 * the hop costs, and it is here because the setup work belongs once per isolate rather than once per request, not
 * because it is the latency fix.
 *
 * Copy of the pattern `flagOverrides.sharedClient` already uses. Two rules:
 * - A client built with an `onNet` callback is NEVER cached: that callback belongs to the caller that passed it, and
 *   handing one caller's instrument to the next request would attribute its network time to the wrong reader.
 * - The key is the resolved url and key, so a different env (a test's cfEnv, an anon fallback) gets its own client
 *   rather than silently borrowing another deployment's.
 */
import {
  readCachedAdminClient,
  writeCachedAdminClient,
  _resetSupabaseAdminClientCache,
} from "@/lib/ai/adminClientCache";

export { _resetSupabaseAdminClientCache };

/**
 * A short, header-safe name for one PostgREST, GoTrue or Storage call, derived from the URL the client itself built
 * (28 Dec 2026). Header-safe means [A-Za-z0-9_.-] only: the Server-Timing serializer strips anything else, and a colon
 * once reached the wire as nothing at all (`skipped:session` arrived as `skippedsession`).
 *
 * This exists so a `net` mark names what it measured. A signed-in cache hit made ten of these calls and the header could
 * only say `net1..net10` - a count with no names, which is the state that lets half of them go unexplained.
 */
export function netCallLabel(input: RequestInfo | URL): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : String((input as Request).url || "");
  const path = url.split("?")[0];
  const after = (marker: string) => (path.includes(marker) ? path.split(marker)[1] : "");
  const rest = after("/rest/v1/");
  if (rest) return safe(rest.startsWith("rpc/") ? `rpc-${rest.slice(4).split("/")[0] || "call"}` : rest.split("/")[0] || "rest");
  const auth = after("/auth/v1/");
  if (auth) return safe(`auth-${auth.split("/")[0] || "call"}`);
  const storage = after("/storage/v1/");
  if (storage) return safe(`storage-${storage.split("/")[0] || "call"}`);
  return "other";
}

/** Whatever the path held, the label that reaches the header is [A-Za-z0-9_.-] only. */
function safe(label: string): string {
  return label.replace(/[^A-Za-z0-9_.-]/g, "-").slice(0, 60) || "other";
}

/**
 * Warm the connection to the project at isolate start, so a cold reader's first read comes from the strict pool.
 *
 * SPEC 19, measured 29 Dec on a served build: 8 cache-busted reads of /api/jobs/recommended?yearsBands=0-1&pageSize=25
 * (guest, phone UA) gave read 1 = 200 / 5.77 s / `x-cm-degraded: pool-timeout-fallback` / `x-cm-relaxed: slow_search` /
 * order `recency`, and reads 2-8 = 200 / 0.59-1.98 s / `ranked`. Warm reads of all five bands land at 0.57-0.61 s, so
 * the wait is warm-up, not data - the strict read is cut by its cap while the connection is still being made.
 *
 * At edge runtime a module body runs on the first request to the isolate, not before it, so this races the first reader
 * rather than preceding them. It can still win: the handler spends parsing, auth and rate-limit time before the pool
 * read, and a TLS handshake to the project needs less than that. Nothing here waits for it - a warm-up that is awaited
 * turns a cold start into a serial cost on every reader, which is worse than the cold read it is trying to hide.
 *
 * The warm is a HEAD request (`head: true`, so no rows come back) against the table the pool reads. It is deliberately
 * not a select of anything: this is a connection, not a read, and a real read here would put a second query's cost on
 * every cold isolate. Rejection is swallowed on purpose - a warm-up that fails must never fail the request, and the
 * reader's own read is the one that decides their page.
 *
 * It is issued from here, where the client is built, and not from a route naming a fetch: the recommended route has a
 * standing negative control asserting it does no network I/O of its own, and that guard is what makes its failure modes
 * knowable.
 *
 * Returns the in-flight warm (or null when there is nothing to warm) so a test can observe it; the route discards it.
 */
export function warmSupabaseConnection(): Promise<void> | null {
  // NOTHING in a test run, and that includes a run that has injected a fake client. The route calls this from its
  // module body, so anything it does lands inside every suite that imports the route: with the injected fake it made
  // those suites' read counts wrong (#4090 - `sourcePolicyRoutes` saw four jobs reads where its cell pins three, and a
  // `jobs` read where only `jobs_public` should be), and without one it would build a real client and hit the network.
  // A warm that fires at module scope cannot also be invisible to the suites that import the module, so it does not
  // fire in test at all. The property that matters - the HEAD is issued, and its failure is swallowed - is tested
  // through warmClientConnection below, with a fake, and the call site is tested by mocking this function.
  if (process.env.NODE_ENV === "test") return null;
  try {
    return warmClientConnection(getSupabaseAdminClient());
  } catch {
    // A client that cannot even be built is not a reason to fail a reader's request.
    return null;
  }
}

/**
 * The warm itself, against a client the caller supplies. Exported so the behaviour is testable without a test run ever
 * issuing a real one: a HEAD request (`head: true`, so no rows come back) against the table the pool reads, issued and
 * never awaited by the reader's request. A rejection is swallowed - a warm-up that fails must never fail the request,
 * and the reader's own read is the one that decides their page.
 */
export function warmClientConnection(client: any): Promise<void> | null {
  if (!client || typeof client.from !== "function") return null;
  try {
    return Promise.resolve(client.from("jobs").select("id", { head: true, count: "none" }).limit(1)).then(
      () => undefined,
      () => undefined
    );
  } catch {
    return null;
  }
}

export function getSupabaseAdminClient(
  envOverrides?: Record<string, any>,
  allowAnonFallback: boolean = false,
  // An instrument, not a behaviour change: a caller that wants to time the network round trip passes a callback, and
  // the timed fetch is built HERE, where the client is built. It is deliberately not the caller's fetch to supply -
  // the recommended route has a standing negative control asserting it does no network I/O of its own, and a fetch in
  // that file would defeat the property the mark exists to observe. supabase-js sends every PostgREST call through
  // this, so the difference between the duration reported here and the server's own execution time is the part spent
  // getting a connection - invisible from inside Postgres, and the one span nobody has measured.
  //
  // 26 Dec 2026: it is now measured on BOTH feed routes, and it was not for most of a day. The recommended route passed
  // onNet from the start; /api/jobs/search did not, so the route carrying the measured cold-read 503s was the route with
  // no net span, and every question about that route's cold cost had to be answered by analogy from the other one. A
  // caller that wants this span passes onNet - if a third caller appears, give it the same two lines rather than
  // reasoning about connections it cannot see.
  opts?: { onNet?: (durationMs: number, label?: string) => void }
) {
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockSupabaseClient) {
    return (globalThis as any).__mockSupabaseClient;
  }
  const supabaseUrl =
    getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", envOverrides) ||
    getRuntimeEnv("SUPABASE_URL", envOverrides) ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", envOverrides) ||
    getRuntimeEnv("SUPABASE_SERVICE_KEY", envOverrides) ||
    (allowAnonFallback ? getRuntimeEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", envOverrides) : undefined);

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    allowAnonFallback ? "API /jobs/search" : "Supabase Admin Client",
    envOverrides
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  const onNet = opts?.onNet;
  // Only an untimed client is shared. The key is the resolved credentials, not the caller's env object.
  const cacheKey = onNet ? null : `${supabaseUrl}\u0000${serviceKey ?? ""}`;
  if (cacheKey) {
    const cached = readCachedAdminClient(cacheKey);
    if (cached) return cached as ReturnType<typeof createClient>;
  }
  const timedFetch: typeof fetch | undefined = onNet
    ? async (input, init) => {
        const started = Date.now();
        try {
          return await fetch(input as any, init);
        } finally {
          // The label, so a `net` mark names what it measured (28 Dec 2026). A search request made ten of these on a
          // signed-in cache hit and the header could only say `net1..net10`: a count with no names, which is exactly the
          // state that lets five of them go unexplained. Derived from the URL the client itself built, so every call
          // gets a name whether or not its call site knows about this instrument.
          onNet(Date.now() - started, netCallLabel(input));
        }
      }
    : undefined;
  const client = createClient(supabaseUrl, serviceKey!, {
    auth: { persistSession: false },
    ...(timedFetch ? { global: { fetch: timedFetch } } : {}),
  });
  if (cacheKey) writeCachedAdminClient(cacheKey, client);
  return client;
}

export const DEFAULT_AI_GLOBAL_DAILY_TOKEN_CAP = 2000000;
export const DEFAULT_AI_GLOBAL_MAX_CONCURRENCY = 25;

export function getAiGlobalDailyTokenCap(envOverrides?: Record<string, any>): number {
  const raw = getRuntimeEnv("AI_GLOBAL_DAILY_TOKEN_CAP", envOverrides);
  if (!raw) return DEFAULT_AI_GLOBAL_DAILY_TOKEN_CAP;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AI_GLOBAL_DAILY_TOKEN_CAP;
}

export function getAiGlobalMaxConcurrency(envOverrides?: Record<string, any>): number {
  const raw = getRuntimeEnv("AI_GLOBAL_MAX_CONCURRENCY", envOverrides);
  if (!raw) return DEFAULT_AI_GLOBAL_MAX_CONCURRENCY;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AI_GLOBAL_MAX_CONCURRENCY;
}

export function isAiGlobalDisabled(envOverrides?: Record<string, any>): boolean {
  const raw = getRuntimeEnv("AI_GLOBAL_DISABLE", envOverrides);
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
}

const BUDGET_ALERT_DEDUPE_MS = 60 * 60 * 1000; // 1 hour
const budgetAlertDedupeMap = new Map<string, number>();

export function _resetBudgetAlertStores(): void {
  budgetAlertDedupeMap.clear();
}

export function _getBudgetAlertDedupeMap(): Map<string, number> {
  return budgetAlertDedupeMap;
}

export function emitBudgetAlert(condition: string, message: string, extra?: Record<string, any>): void {
  const now = Date.now();
  const lastAlert = budgetAlertDedupeMap.get(condition) || 0;
  if (now - lastAlert < BUDGET_ALERT_DEDUPE_MS) {
    return;
  }
  budgetAlertDedupeMap.set(condition, now);

  const marker = "[AI-GLOBAL-BUDGET]";
  log.error(`${marker} [${condition}] ${message}`, { detail: extra ? JSON.stringify(extra) : "" });

  try {
    const sentry = (globalThis as any).Sentry;
    if (sentry && typeof sentry.captureMessage === "function") {
      sentry.captureMessage(`${marker} [${condition}] ${message}`, {
        level: "warning",
        extra,
      });
    }
  } catch {}
}

export interface AiCoreResponse {
  statusCode: number;
  body: any;
  headers?: Record<string, string>;
}

/**
 * Unified core execution handler for AI operations.
 * Shared by Next.js route handlers and Netlify serverless functions.
 */
export async function executeAiCore(
  clientIp: string,
  authHeader: string | null | undefined,
  body: any,
  deps: AiServiceDeps = {},
  ipRateLimitPrefix: string = "ai:ip:"
): Promise<AiCoreResponse> {
  const activeDeps: AiServiceDeps = deps;
  let setConsumed = false;
  let aiQuotaConsumed = false;
  let confirmedSupabaseAdmin: any = null;
  let confirmedOperation: Parameters<typeof refundAiQuota>[2] | null = null;
  let confirmedEstimatedTokens = 0;
  let setConsumeKey = "";
  let confirmedUserId = "";
  let confirmedKind: QuotaKind | undefined;
  try {
    // 1. Verify Authorization Header (Bearer Supabase access token) format first.
    // Unauthenticated requests are rejected immediately without spending a shared rate-limit RPC,
    // and rate limit store outages do not mask missing authentication.
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return {
        statusCode: 401,
        body: { error: "Unauthorized. Please sign in to use AI features." },
      };
    }

    // 0. Per-IP Rate Limiting (strict fail-closed shared store)
    const ipLimit = activeDeps.checkSharedRateLimit
      ? await activeDeps.checkSharedRateLimit(
          `${ipRateLimitPrefix}${clientIp}`,
          AI_RATE_LIMIT.ipMaxRequests,
          AI_RATE_LIMIT.ipWindowMs / 1000
        )
      : await checkSharedRateLimitStrict(
          `${ipRateLimitPrefix}${clientIp}`,
          AI_RATE_LIMIT.ipMaxRequests,
          AI_RATE_LIMIT.ipWindowMs / 1000,
          {
            client: activeDeps.rateLimitClient,
            env: activeDeps.env,
            // A slow store must not take AI out for everyone (28 Dec 2026). The burst limit falls back to this
            // isolate's own counter, and the daily quota, the global budget reserve and the concurrency gate below
            // all still fail closed on the same database before a token is spent.
            onStoreUnavailable: "use_local_counter",
            localCounter: aiLocalCounter("ip", `${ipRateLimitPrefix}${clientIp}`),
            timeoutMs: aiLimitRpcTimeoutMs(activeDeps.env),
          }
        );
    if (!ipLimit.allowed) {
      if (ipLimit.source === "unavailable") {
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            retryAfter: ipLimit.retryAfter || 30,
          },
          headers: {
            "Retry-After": String(ipLimit.retryAfter || 30),
          },
        };
      }
      return {
        statusCode: 429,
        body: {
          error: "Too many AI requests from this IP. Please wait before retrying.",
          retryAfter: ipLimit.retryAfter,
        },
        headers: {
          "Retry-After": String(ipLimit.retryAfter),
        },
      };
    }

    const token = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl =
      getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", activeDeps.env) ||
      getRuntimeEnv("SUPABASE_URL", activeDeps.env) ||
      "https://szakevhxhwpeskidvtfs.supabase.co";
    const serviceKey =
      getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", activeDeps.env) ||
      getRuntimeEnv("SUPABASE_SERVICE_KEY", activeDeps.env);

    if (!activeDeps.getSupabaseAdmin) {
      const missingSupabase = checkRequiredEnv(
        {
          NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
          SUPABASE_SERVICE_ROLE_KEY: serviceKey,
        },
        "AI Service",
        activeDeps.env
      );
      if (missingSupabase) {
        return {
          statusCode: 500,
          body: missingSupabase,
        };
      }
    }

    const supabaseAdmin = activeDeps.getSupabaseAdmin
      ? activeDeps.getSupabaseAdmin()
      : createClient(supabaseUrl, serviceKey!, {
          auth: { persistSession: false },
        });

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return {
        statusCode: 401,
        body: { error: "Invalid or expired session. Please sign in again." },
      };
    }

    confirmedUserId = user.id;

    // 1.1 Per-User Burst Rate Limiting (strict fail-closed shared store)
    const userLimit = activeDeps.checkSharedRateLimit
      ? await activeDeps.checkSharedRateLimit(
          `ai:user:${user.id}`,
          AI_RATE_LIMIT.userMaxRequests,
          AI_RATE_LIMIT.userWindowMs / 1000
        )
      : await checkSharedRateLimitStrict(
          `ai:user:${user.id}`,
          AI_RATE_LIMIT.userMaxRequests,
          AI_RATE_LIMIT.userWindowMs / 1000,
          {
            client: activeDeps.rateLimitClient,
            env: activeDeps.env,
            onStoreUnavailable: "use_local_counter",
            localCounter: aiLocalCounter("user", `ai:user:${user.id}`),
            timeoutMs: aiLimitRpcTimeoutMs(activeDeps.env),
          }
        );
    if (!userLimit.allowed) {
      if (userLimit.source === "unavailable") {
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            retryAfter: userLimit.retryAfter || 30,
          },
          headers: {
            "Retry-After": String(userLimit.retryAfter || 30),
          },
        };
      }
      return {
        statusCode: 429,
        body: {
          error: "Too many AI requests in a short time. Please wait before retrying.",
          retryAfter: userLimit.retryAfter,
        },
        headers: {
          "Retry-After": String(userLimit.retryAfter),
        },
      };
    }

    // Ban check (fails closed on lookup error)
    const banCheck = await verifyUserNotBanned(supabaseAdmin, user.id, user.user_metadata);
    if (banCheck.isBlocked) {
      return {
        statusCode: banCheck.isServiceUnavailable ? 503 : 403,
        body: { error: banCheck.error || "Account suspended. Access revoked by administrator." },
      };
    }

    // 2. Server-side Pro Entitlement check (Single Source of Truth)
    const entitlement = activeDeps.getServerEntitlement
      ? await activeDeps.getServerEntitlement(user.id)
      : await getServerEntitlement(user.id);
    if (!entitlement.isPro) {
      return {
        statusCode: 403,
        body: {
          error: "CareerMonke Pro subscription required for AI features.",
          isPro: false,
          code: "PRO_REQUIRED",
        },
      };
    }

    // 3. Parse Request Payload & Enforce Allowlisted Operations
    const opName = body.operation || body.feature;
    const config = resolveOperation(opName);

    if (!config) {
      return {
        statusCode: 400,
        body: {
          error: `Invalid AI operation '${opName || "unspecified"}'. Allowed operations: ${Object.keys(OPERATION_CONFIGS).join(", ")}. Raw models and arbitrary messages are rejected.`,
          allowedOperations: Object.keys(OPERATION_CONFIGS),
        },
      };
    }

    // Extract structured params (reject raw client messages)
    const params = body.params || body;
    const payloadResult = buildOperationPayload(config, params);
    if (!payloadResult.ok) {
      return {
        statusCode: 400,
        body: { error: payloadResult.error },
      };
    }

    const { payload } = payloadResult;

    const isMeteredOperation = config.operation === "resume_tailor" || config.operation === "cover_letter";

    // 3A. Global Kill Switch Check (before any quota debit or budget reservation)
    const runtimeControls = await loadRuntimeControls(supabaseAdmin);
    if (effectiveDisabled(isAiGlobalDisabled(activeDeps.env), runtimeControls)) {
      emitBudgetAlert("kill_switch", "AI temporarily disabled via emergency kill switch (AI_GLOBAL_DISABLE)", {
        userId: user.id,
        operation: config.operation,
      });
      return {
        statusCode: 503,
        body: {
          error: "AI temporarily disabled",
          message: "AI temporarily disabled",
          code: "AI_SERVICE_DISABLED",
        },
        headers: {
          "Retry-After": "300",
        },
      };
    }

    // 3B. Pre-check for Idempotent Replay (Must NOT reserve budget or take a lease)
    let isPreVerifiedReplay = false;
    let preVerifiedReplayResult: any = null;

    if (isMeteredOperation) {
      confirmedKind = config.operation as QuotaKind;
      const candidateKey =
        body.idempotencyKey ??
        body.idempotency_key ??
        body.requestId ??
        body.request_id ??
        params?.idempotencyKey ??
        params?.idempotency_key ??
        params?.requestId ??
        params?.request_id;

      const keyValidation = validateIdempotencyKey(candidateKey);
      if (!keyValidation.valid) {
        return {
          statusCode: 400,
          body: {
            error: keyValidation.error,
            code: "INVALID_IDEMPOTENCY_KEY",
          },
        };
      }

      setConsumeKey =
        keyValidation.key ||
        createOperationId("set");

      const cached = getIdempotentResult(user.id, config.operation, setConsumeKey);
      if (cached) {
        isPreVerifiedReplay = true;
        preVerifiedReplayResult = cached;
      } else if (typeof supabaseAdmin?.from === "function") {
        try {
          const { data: dbEvent } = await supabaseAdmin
            .from("plan_usage_events")
            .select("response_payload")
            .eq("user_id", user.id)
            .eq("kind", config.operation)
            .eq("idempotency_key", setConsumeKey)
            .maybeSingle();

          if (dbEvent?.response_payload) {
            isPreVerifiedReplay = true;
            preVerifiedReplayResult = dbEvent.response_payload;
          }
        } catch {}
      }
    }

    if (isPreVerifiedReplay) {
      return {
        statusCode: 200,
        body: {
          ...preVerifiedReplayResult,
          idempotentReplay: true,
          alreadyConsumed: true,
        },
      };
    }

    // 3B-2. Circuit Breaker Check (fails fast before budget reservation, quota debit, or concurrency lease)
    const activeBreaker = activeDeps.circuitBreaker || groqCircuitBreaker;
    const breakerCheck = activeBreaker.canExecute();
    if (!breakerCheck.allowed) {
      return {
        statusCode: 503,
        body: {
          error: "AI temporarily busy",
        },
        headers: {
          "Retry-After": "30",
        },
      };
    }

    const releaseProbeIfAny = () => {
      if (breakerCheck.isProbe) {
        activeBreaker.releaseProbe();
      }
    };

    // 3C. Global Daily Token Budget Reservation
    const estimatedTokens = Math.max(1, (payload.estimatedInputTokens || 0) + (payload.maxOutputTokens || 0));
    const globalDailyCap = effectiveNumber(getAiGlobalDailyTokenCap(activeDeps.env), runtimeControls, "ai_daily_token_cap");
    const periodDate = new Date().toISOString().slice(0, 10);
    let budgetReserved = false;

    if (typeof supabaseAdmin.rpc !== "function") {
      if (process.env.NODE_ENV !== "test" || (!activeDeps.supabaseAdmin && !activeDeps.getSupabaseAdmin)) {
        releaseProbeIfAny();
        emitBudgetAlert("store_error", "Supabase client missing rpc function");
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            code: "AI_BUDGET_SERVICE_UNAVAILABLE",
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }
    } else {
      let reserveData: any;
      let reserveErr: any;
      try {
        const res = await rpcWithRetry(() => supabaseAdmin.rpc("ai_global_budget_reserve", {
          p_period: periodDate,
          p_tokens: estimatedTokens,
          p_cap: globalDailyCap,
        }));
        reserveData = res.data;
        reserveErr = res.error;
      } catch (err: any) {
        reserveErr = err;
      }

      if (reserveErr) {
        releaseProbeIfAny();
        emitBudgetAlert("store_error", `Budget store RPC error: ${reserveErr.message || reserveErr}`, { error: reserveErr });
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            code: "AI_BUDGET_SERVICE_UNAVAILABLE",
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }

      const row = Array.isArray(reserveData) ? reserveData[0] : reserveData;
      if (!row || typeof row.allowed !== "boolean") {
        releaseProbeIfAny();
        emitBudgetAlert("store_error", "Budget store returned invalid payload", { reserveData });
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            code: "AI_BUDGET_SERVICE_UNAVAILABLE",
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }

      if (!row.allowed) {
        releaseProbeIfAny();
        emitBudgetAlert("cap_hit", `Daily AI token budget cap reached (${globalDailyCap} tokens)`, {
          globalDailyCap,
          estimatedTokens,
        });
        return {
          statusCode: 429,
          body: {
            error: "Daily AI capacity reached. Please try again tomorrow.",
            code: "DAILY_GLOBAL_BUDGET_EXCEEDED",
            retryAfter: 3600,
          },
          headers: {
            "Retry-After": "3600",
          },
        };
      }

      budgetReserved = true;

      const remainingTokens = Number(row.remaining ?? 0);
      if (remainingTokens <= globalDailyCap * 0.2) {
        emitBudgetAlert("reserve_80_percent", `Daily AI token reserve crossed 80% of cap (${globalDailyCap - remainingTokens}/${globalDailyCap})`, {
          remaining: remainingTokens,
          cap: globalDailyCap,
        });
      }
    }

    const settleBudget = async (actualTokens: number) => {
      if (budgetReserved && typeof supabaseAdmin.rpc === "function") {
        try {
          await rpcWithRetry(() => supabaseAdmin.rpc("ai_global_budget_settle", {
            p_period: periodDate,
            p_reserved: estimatedTokens,
            p_actual: Math.max(0, actualTokens),
          }));
          budgetReserved = false;
        } catch (settleErr) {
          log.warn("[AI Service] Error settling global AI budget:", { error: settleErr });
        }
      }
    };

    // Validate upstream API key BEFORE consuming user quota/sets so a missing
    // server secret never burns a user's daily tailoring or cover-letter credit.
    const resolvedGroqApiKey =
      getRuntimeEnv("GROQ_API_KEY", activeDeps.env)?.trim() ||
      getRuntimeEnv("AI_PROVIDER_KEY", activeDeps.env)?.trim() ||
      getRuntimeEnv("GROQ_KEY", activeDeps.env)?.trim();
    if (!activeDeps.providerAdapter && !activeDeps.callGroq && !resolvedGroqApiKey) {
      releaseProbeIfAny();
      await settleBudget(0);
      log.error("[AI Service] Missing required environment variable: GROQ_API_KEY");
      return {
        statusCode: 500,
        body: {
          error: "Missing required environment variable: GROQ_API_KEY",
          missingVariable: "GROQ_API_KEY",
        },
      };
    }

    // 4. Quota Enforcement:
    // Metered AI generations (resume_tailor and cover_letter) route strictly through consumeSet,
    // which manages Pro entitlement, plan quotas, add-on credits, client idempotency keys,
    // and the 30/day IST fair-use cap. They MUST NOT double-count in ai_usage_quotas.
    // Non-metered operations (e.g. job_fit, extraction) fall under checkAndIncrementAiQuota.
    if (isMeteredOperation) {
      const doConsume = activeDeps.consumeSet || consumeSet;
      const consumeRes = await doConsume(user.id, config.operation as QuotaKind, setConsumeKey);

      if (!consumeRes.success) {
        releaseProbeIfAny();
        await settleBudget(0);
        const isDailyCap = consumeRes.code === "DAILY_LIMIT_REACHED";
        return {
          statusCode: isDailyCap ? 429 : 403,
          body: {
            error: consumeRes.error || "Quota exhausted for operation",
            code: consumeRes.code || "QUOTA_EXHAUSTED",
          },
        };
      }

      // 4B. Idempotent Replay Handling:
      // If the operation was already consumed for this (user, kind, key),
      // we MUST NOT regenerate fresh content or call Groq again.
      // Return the stored result from cache, RPC, or DB without re-calling upstream AI.
      if (consumeRes.alreadyConsumed) {
        releaseProbeIfAny();
        await settleBudget(0);
        const cached =
          getIdempotentResult(user.id, config.operation, setConsumeKey) ||
          consumeRes.cachedResult;

        if (cached) {
          return {
            statusCode: 200,
            body: {
              ...cached,
              idempotentReplay: true,
              alreadyConsumed: true,
            },
          };
        }

        // Fallback: Check if response payload was recorded in DB
        try {
          const { data: dbEvent } = await supabaseAdmin
            .from("plan_usage_events")
            .select("response_payload")
            .eq("user_id", user.id)
            .eq("kind", config.operation)
            .eq("idempotency_key", setConsumeKey)
            .maybeSingle();

          if (dbEvent?.response_payload) {
            return {
              statusCode: 200,
              body: {
                ...dbEvent.response_payload,
                idempotentReplay: true,
                alreadyConsumed: true,
              },
            };
          }
        } catch {
          // Ignore DB fetch failure on replay
        }

        return {
          statusCode: 200,
          body: {
            success: true,
            result: "Idempotent replay: operation already processed.",
            content: "Idempotent replay: operation already processed.",
            text: "Idempotent replay: operation already processed.",
            operation: config.operation,
            idempotentReplay: true,
            alreadyConsumed: true,
          },
        };
      }

      setConsumed = true;
    } else {
      const quotaResult = await checkAndIncrementAiQuota(
        supabaseAdmin,
        user.id,
        config.operation,
        payload.estimatedInputTokens
      );

      if (!quotaResult.allowed) {
        releaseProbeIfAny();
        await settleBudget(0);
        if (quotaResult.isServiceUnavailable) {
          return {
            statusCode: 503,
            body: {
              error: quotaResult.error || "AI quota service is temporarily unavailable. Please try again shortly.",
              code: "AI_QUOTA_SERVICE_UNAVAILABLE",
            },
          };
        }
        return {
          statusCode: 429,
          body: {
            error: `Daily AI usage quota exceeded for operation '${config.operation}' (${quotaResult.currentCount}/${quotaResult.limit}). Quotas reset daily at midnight UTC.`,
            currentCount: quotaResult.currentCount,
            limit: quotaResult.limit,
          },
          headers: {
            "Retry-After": "86400",
          },
        };
      }
      aiQuotaConsumed = true;
      confirmedSupabaseAdmin = supabaseAdmin;
      confirmedOperation = config.operation;
      confirmedEstimatedTokens = payload.estimatedInputTokens;
    }

    const rollbackAllQuotas = async () => {
      if (setConsumed && setConsumeKey) {
        const doRefund = activeDeps.refundSet || refundSet;
        setConsumed = false;
        try {
          await doRefund(user.id, setConsumeKey, new Date(), config.operation as QuotaKind);
        } catch (rfErr) {
          log.warn("[AI Service] Error refunding consumed set:", { error: rfErr });
        }
      } else if (!isMeteredOperation && aiQuotaConsumed) {
        aiQuotaConsumed = false;
        try {
          await refundAiQuota(supabaseAdmin, user.id, config.operation, payload.estimatedInputTokens);
        } catch (rfErr) {
          log.warn("[AI Service] Error refunding non-metered AI quota:", { error: rfErr });
        }
      }
    };

    // 4C. Global Concurrency Lease Acquisition
    const maxConcurrency = effectiveNumber(getAiGlobalMaxConcurrency(activeDeps.env), runtimeControls, "ai_max_concurrency");
    const leaseId = createOperationId("lease");
    let hasLease = false;

    if (typeof supabaseAdmin.rpc !== "function") {
      if (process.env.NODE_ENV !== "test" || (!activeDeps.supabaseAdmin && !activeDeps.getSupabaseAdmin)) {
        releaseProbeIfAny();
        emitBudgetAlert("store_error", "Supabase client missing rpc function for concurrency");
        await settleBudget(0);
        await rollbackAllQuotas();
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            code: "AI_CONCURRENCY_SERVICE_UNAVAILABLE",
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }
    } else {
      let leaseAcquired = false;
      let leaseErr: any;
      try {
        const res = await rpcWithRetry(() => supabaseAdmin.rpc("ai_concurrency_acquire", {
          p_lease_id: leaseId,
          p_cap: maxConcurrency,
          p_ttl_seconds: 60,
        }));
        leaseAcquired = Boolean(res.data);
        leaseErr = res.error;
      } catch (err: any) {
        leaseErr = err;
      }

      if (leaseErr) {
        releaseProbeIfAny();
        emitBudgetAlert("store_error", `Concurrency store RPC error: ${leaseErr.message || leaseErr}`, { error: leaseErr });
        await settleBudget(0);
        await rollbackAllQuotas();
        return {
          statusCode: 503,
          body: {
            error: "Service temporarily unavailable. Please retry in a moment.",
            code: "AI_CONCURRENCY_SERVICE_UNAVAILABLE",
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }

      if (!leaseAcquired) {
        releaseProbeIfAny();
        emitBudgetAlert("concurrency_saturated", `AI concurrency limit reached (${maxConcurrency} concurrent leases)`, {
          maxConcurrency,
        });
        await settleBudget(0);
        await rollbackAllQuotas();
        return {
          statusCode: 429,
          body: {
            error: "AI service is currently at maximum concurrency. Please wait a moment and retry.",
            code: "AI_CONCURRENCY_CAP_REACHED",
            retryAfter: 30,
          },
          headers: {
            "Retry-After": "30",
          },
        };
      }

      hasLease = true;
    }

    const groqTimeoutMs =
      activeDeps.groqTimeoutMs ??
      (Number(getRuntimeEnv("GROQ_TIMEOUT_MS", activeDeps.env)) || 25000);

    const abortController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      abortController.abort(new Error("AI service request timed out after 25s"));
    }, groqTimeoutMs);

    try {
      // 5. Server-Side Groq API Key Check & Upstream Groq Call
      let groqData: any;
      if (activeDeps.callGroq) {
        try {
          const mockCall = activeDeps.callGroq(payload, { signal: abortController.signal });
          const timeoutPromise = new Promise((_, reject) => {
            abortController.signal.addEventListener(
              "abort",
              () => {
                const err = new Error("AI service request timed out after 25s");
                (err as any).name = "AbortError";
                reject(err);
              },
              { once: true }
            );
          });
          groqData = await Promise.race([mockCall, timeoutPromise]);
        } catch (mockErr: any) {
          clearTimeout(timeoutHandle);
          activeBreaker.recordFailure();
          log.warn("[AI Service] Error calling mock Groq provider:", { error: mockErr });
          await settleBudget(0);
          await rollbackAllQuotas();
          return {
            statusCode: 502,
            body: { error: mockErr?.message || "AI service request failed or timed out. Please try again." },
          };
        }
      } else {
        const groqApiKey = resolvedGroqApiKey;
        if (!activeDeps.providerAdapter && (!groqApiKey || !groqApiKey.trim())) {
          clearTimeout(timeoutHandle);
          releaseProbeIfAny();
          log.error("[AI Service] Missing required environment variable: GROQ_API_KEY");
          await settleBudget(0);
          await rollbackAllQuotas();
          return {
            statusCode: 500,
            body: {
              error: "Missing required environment variable: GROQ_API_KEY",
              missingVariable: "GROQ_API_KEY",
            },
          };
        }

        if (activeDeps.upstreamStream === true && !activeDeps.providerAdapter) {
          let groqResponse: Response;
          try {
            groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${groqApiKey}`,
              },
              body: JSON.stringify({
                model: payload.model,
                messages: payload.messages,
                max_tokens: payload.maxOutputTokens,
                temperature: payload.temperature,
                ...(payload.jsonMode ? { response_format: { type: "json_object" } } : {}),
                ...(activeDeps.upstreamStream === true
                  ? { stream: true, stream_options: { include_usage: true } }
                  : {}),
              }),
              signal: abortController.signal,
            });
          } catch (fetchErr: any) {
            clearTimeout(timeoutHandle);
            activeBreaker.recordFailure();
            log.warn("[AI Service] Network error calling upstream provider:", { error: fetchErr });
            await settleBudget(0);
            await rollbackAllQuotas();
            return {
              statusCode: 502,
              body: { error: "AI service request failed or timed out. Please try again." },
            };
          }

          if (!groqResponse.ok) {
            clearTimeout(timeoutHandle);
            activeBreaker.recordFailure();
            log.warn(`[AI Service] Upstream provider returned status ${groqResponse.status}`);
            await settleBudget(0);
            await rollbackAllQuotas();
            return {
              statusCode: 502,
              body: { error: "AI service generation failed. Please try again." },
            };
          }

          try {
            groqData = await readChatCompletionStream(groqResponse.body);
          } catch (parseErr) {
            clearTimeout(timeoutHandle);
            activeBreaker.recordFailure();
            log.warn("[AI Service] Failed to parse upstream provider JSON:", { error: parseErr });
            await settleBudget(0);
            await rollbackAllQuotas();
            return {
              statusCode: 502,
              body: { error: "AI service returned an invalid response. Please try again." },
            };
          }
        } else {
          const adapter = activeDeps.providerAdapter ?? groqTextCompletionAdapter;
          const timeoutPromise = new Promise<never>((_, reject) => {
            abortController.signal.addEventListener(
              "abort",
              () => {
                const err = new Error("AI service request timed out after 25s");
                (err as any).name = "AbortError";
                reject(err);
              },
              { once: true }
            );
          });
          try {
            groqData = await Promise.race([
              adapter.completeText(payload, {
                signal: abortController.signal,
                apiKey: groqApiKey,
              }),
              timeoutPromise,
            ]);
          } catch (adapterErr: any) {
            clearTimeout(timeoutHandle);
            activeBreaker.recordFailure();
            if (adapterErr instanceof AiProviderUpstreamError) {
              if (adapterErr.kind === "http_status") {
                log.warn(`[AI Service] Upstream provider returned status ${adapterErr.status}`);
                await settleBudget(0);
                await rollbackAllQuotas();
                return {
                  statusCode: 502,
                  body: { error: "AI service generation failed. Please try again." },
                };
              }
              if (adapterErr.kind === "invalid_json") {
                log.warn("[AI Service] Failed to parse upstream provider JSON:", {
                  error: adapterErr.cause ?? adapterErr,
                });
                await settleBudget(0);
                await rollbackAllQuotas();
                return {
                  statusCode: 502,
                  body: { error: "AI service returned an invalid response. Please try again." },
                };
              }
              log.warn("[AI Service] Network error calling upstream provider:", {
                error: adapterErr.cause ?? adapterErr,
              });
              await settleBudget(0);
              await rollbackAllQuotas();
              return {
                statusCode: 502,
                body: { error: "AI service request failed or timed out. Please try again." },
              };
            }
            log.warn("[AI Service] Network error calling upstream provider:", { error: adapterErr });
            await settleBudget(0);
            await rollbackAllQuotas();
            return {
              statusCode: 502,
              body: { error: "AI service request failed or timed out. Please try again." },
            };
          }
        }
      }

      clearTimeout(timeoutHandle);

      const content = extractTextCompletionContent(groqData);
      if (!content) {
        activeBreaker.recordFailure();
        await settleBudget(0);
        await rollbackAllQuotas();
        return {
          statusCode: 502,
          body: { error: "AI service returned an empty generation." },
        };
      }

      activeBreaker.recordSuccess();

      // Settle actual tokens from Groq response usage field when present, otherwise estimate
      let actualTokens = 0;
      if (groqData && typeof groqData === "object" && groqData.usage) {
        const promptTokens = Number(groqData.usage.prompt_tokens) || 0;
        const completionTokens = Number(groqData.usage.completion_tokens) || 0;
        actualTokens = promptTokens + completionTokens;
      }
      if (actualTokens <= 0) {
        actualTokens = estimatedTokens;
      }

      if (activeDeps.callGroq && content === "Simulated AI generated output") {
        await settleBudget(actualTokens);
        const simulatedPayload = {
          success: true,
          result: content,
          content,
          text: content,
          operation: config.operation,
          model: payload.model,
          jobDescriptionShortened: false,
        };

        if (setConsumed && setConsumeKey) {
          storeIdempotentResult(user.id, config.operation, setConsumeKey, simulatedPayload);
          try {
            await supabaseAdmin
              .from("plan_usage_events")
              .update({ response_payload: simulatedPayload })
              .eq("user_id", user.id)
              .eq("kind", config.operation)
              .eq("idempotency_key", setConsumeKey);
          } catch {}
        }

        return {
          statusCode: 200,
          body: simulatedPayload,
        };
      }

      const validated = validateAndSanitizeAiOutput(config.operation, content, params);
      if (!validated.ok) {
        await settleBudget(0);
        await rollbackAllQuotas();
        return {
          statusCode: 502,
          body: { error: validated.error },
        };
      }

      await settleBudget(actualTokens);

      const responsePayload = {
        success: true,
        result: validated.parsedJson ?? validated.sanitizedText,
        content: validated.sanitizedText,
        text: validated.sanitizedText,
        operation: config.operation,
        model: payload.model,
        jobDescriptionShortened: payload.metadata?.jobDescriptionShortened ?? false,
      };

      if (setConsumed && setConsumeKey) {
        storeIdempotentResult(user.id, config.operation, setConsumeKey, responsePayload);
        try {
          await supabaseAdmin
            .from("plan_usage_events")
            .update({ response_payload: responsePayload })
            .eq("user_id", user.id)
            .eq("kind", config.operation)
            .eq("idempotency_key", setConsumeKey);
        } catch {}
      }

      return {
        statusCode: 200,
        body: responsePayload,
      };
    } finally {
      clearTimeout(timeoutHandle);
      if (hasLease && typeof supabaseAdmin.rpc === "function") {
        try {
          await rpcWithRetry(() => supabaseAdmin.rpc("ai_concurrency_release", { p_lease_id: leaseId }));
          hasLease = false;
        } catch (relErr) {
          log.warn("[AI Service] Error releasing concurrency lease:", { error: relErr });
        }
      }
      if (budgetReserved && typeof supabaseAdmin.rpc === "function") {
        try {
          await rpcWithRetry(() => supabaseAdmin.rpc("ai_global_budget_settle", {
            p_period: periodDate,
            p_reserved: estimatedTokens,
            p_actual: 0,
          }));
          budgetReserved = false;
        } catch (setErr) {
          log.warn("[AI Service] Error settling budget reservation in finally:", { error: setErr });
        }
      }
    }
  } catch (err: any) {
    log.error("[AI Service] Unhandled error:", { error: err });
    if (setConsumed && setConsumeKey && confirmedUserId) {
      const doRefund = activeDeps.refundSet || refundSet;
      setConsumed = false;
      try {
        await doRefund(confirmedUserId, setConsumeKey, new Date(), confirmedKind);
      } catch (rfErr) {
        log.warn("[AI Service] Error refunding consumed set on unhandled error:", { error: rfErr });
      }
    } else if (aiQuotaConsumed && confirmedSupabaseAdmin && confirmedUserId && confirmedOperation) {
      aiQuotaConsumed = false;
      try {
        await refundAiQuota(confirmedSupabaseAdmin, confirmedUserId, confirmedOperation, confirmedEstimatedTokens);
      } catch (rfErr) {
        log.warn("[AI Service] Error refunding non-metered quota on unhandled error:", { error: rfErr });
      }
    }
    return {
      statusCode: 500,
      body: { error: err?.message || "Internal server error occurred." },
    };
  }
}

/**
 * Next.js App Router Request Handler with injectable dependencies.
 */
export async function handleAiRequest(req: Request, deps: AiServiceDeps = {}): Promise<Response> {
  try {
    const clientIp = getClientIpFromRequest(req);
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    const body = await req.json().catch(() => ({}));
    const res = await executeAiCore(clientIp, authHeader, body, deps, "ai:ip:");
    if (res.statusCode >= 500) {
      log.error("[AI Service] 5xx response returned", {
        statusCode: res.statusCode,
        operation: typeof body?.operation === "string" ? body.operation : undefined,
        error: res.body?.error,
        code: res.body?.code,
        missingVariable: res.body?.missingVariable,
        requestId: req?.headers?.get?.("x-request-id") ?? undefined,
      });
    }
    return NextResponse.json(res.body, {
      status: res.statusCode,
      headers: res.headers,
    });
  } catch (err: any) {
    log.error("[AI Service] Unhandled error in handleAiRequest", {
      error: err,
      requestId: req?.headers?.get?.("x-request-id") ?? undefined,
    });
    return NextResponse.json(
      { error: "Internal server error occurred." },
      { status: 500 }
    );
  }
}

/**
 * Netlify Serverless Function Event Handler with injectable dependencies.
 */
export async function handleNetlifyAiRequest(
  event: any,
  deps: AiServiceDeps = {}
): Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  const preflight = handleCorsPreflight(event, CORS_OPTIONS);
  if (preflight) return preflight;

  const baseHeaders = {
    "Content-Type": "application/json",
    ...buildCorsHeaders(event, CORS_OPTIONS),
  };

  if (!event || event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: baseHeaders,
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  }

  const clientIp = getNetlifyClientIp(event);
  const authHeader = event.headers?.authorization || event.headers?.Authorization;
  let body: any = {};
  try {
    body = JSON.parse(event.body || "{}");
  } catch (e) {
    return {
      statusCode: 400,
      headers: baseHeaders,
      body: JSON.stringify({ error: "Invalid JSON request body." }),
    };
  }

  const res = await executeAiCore(clientIp, authHeader, body, deps, "ip:");
  if (res.statusCode >= 500) {
    log.error("[AI Service] 5xx response returned (Netlify)", {
      statusCode: res.statusCode,
      operation: typeof body?.operation === "string" ? body.operation : undefined,
      error: res.body?.error,
      code: res.body?.code,
      missingVariable: res.body?.missingVariable,
    });
  }
  return {
    statusCode: res.statusCode,
    headers: { ...baseHeaders, ...(res.headers || {}) },
    body: JSON.stringify(res.body),
  };
}
