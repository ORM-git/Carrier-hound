import { getRedis, type RedisAdapter } from "@/lib/cache/redis";

/**
 * The demo mint's rate limit, counted in Redis instead of the Supabase RPC.
 *
 * Why this exists (measured 21 Dec 2026, live build bb25c35b): the mint's `rl` stage - one Supabase RPC - is
 * 746-1,014ms warm, and it is the only network call a guest mint makes; `auth` and `mint` measure 0ms. The
 * rate-limit statement itself is fast (mean 3.45ms across 196,586 calls), so the cost is the hop: every Supabase
 * call from the worker costs about a second (countries `db` 1,029ms, categories 1,565ms, search 1,553ms, and a bare
 * /rest/v1/ read 1.27-1.33s). That is a second on every guest demo load, every time, not a cold-start artefact.
 *
 * This module replaces that hop with one Upstash EVAL - atomic INCR plus TTL, global and atomic like the RPC - and
 * leaves every other rate-limited route on the RPC until this has been measured in production.
 *
 * Three rules, in the order they matter:
 *
 * 1. The TTL is set in the same EVAL as the increment. A counter written without an expiry blocks that IP for ever,
 *    silently, with no error anywhere - the one failure this module must never have. The script also repairs a key
 *    that arrives with no expiry, and redisRateLimit.test.ts asserts the TTL is always set before anything else.
 * 2. It never blocks the demo. A missing adapter, a failed call, a malformed reply or a call slower than the budget
 *    answers `null`, and the caller falls back to the limiter it already had.
 * 3. It is off unless DEMO_RATE_LIMIT_REDIS_ENABLED is exactly "true" (registry: src/lib/flags/flags.ts). The flip
 *    is the owner's call, not a deploy decision: while Redis is down the limit degrades from global to per-isolate.
 */

/**
 * The budget for the whole check.
 *
 * 250ms sits above the healthy Upstash round trip (tens of milliseconds) and far below the Supabase RPC it replaces,
 * so a Redis problem costs the guest less than the RPC cost them on every healthy request.
 */
export const REDIS_RATE_LIMIT_BUDGET_MS = 250;

/**
 * One round trip, one atomic decision.
 *
 * INCR first, so the counter is never lost to a crash between two calls; the expiry is set by the same EVAL, so the
 * key cannot outlive its window. `TTL` then answers the window that is left for `retryAfter`; a negative TTL means the
 * key somehow has no expiry, and the script sets one rather than returning a counter that would never reset.
 */
export const REDIS_RATE_LIMIT_SCRIPT = [
  "local c = redis.call('INCR', KEYS[1])",
  "if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
  "local t = redis.call('TTL', KEYS[1])",
  "if t < 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]); t = tonumber(ARGV[1]) end",
  "return {c, t}",
].join("\n");

export interface RedisLimitDecision {
  allowed: boolean;
  /** Seconds until the window resets. 0 when allowed, so a caller cannot publish a wait that is not one. */
  retryAfter: number;
  currentCount: number;
  source: "redis";
}

export interface RedisRateLimitInput {
  /** The counter's key, namespaced by caller (`rl:demo-session:ip:<ip>`). */
  key: string;
  maxRequests: number;
  windowSeconds: number;
  /** Injected in tests; production resolves the process-wide adapter. */
  adapter?: Pick<RedisAdapter, "runScript" | "isEnabled">;
  budgetMs?: number;
}

/** A reply of [count, ttl] with both as integers, or null when it is anything else. */
function readReply(reply: unknown): { count: number; ttl: number } | null {
  if (!Array.isArray(reply) || reply.length < 2) return null;
  const [rawCount, rawTtl] = reply;
  const count = typeof rawCount === "string" && /^\d+$/.test(rawCount) ? Number(rawCount) : rawCount;
  const ttl = typeof rawTtl === "string" && /^-?\d+$/.test(rawTtl) ? Number(rawTtl) : rawTtl;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) return null;
  if (typeof ttl !== "number" || !Number.isSafeInteger(ttl)) return null;
  return { count, ttl };
}

/**
 * The decision, or null when the store could not give one.
 *
 * Not `withResponseDeadline`: that helper logs every expiry as RESPONSE_DEADLINE_EXCEEDED, which is the right alarm
 * for a request deadline and the wrong one for an optional cache that is expected to miss. This race is local, small
 * and silent, and the caller's fallback is the answer.
 */
export async function checkRedisRateLimit(input: RedisRateLimitInput): Promise<RedisLimitDecision | null> {
  const { key, maxRequests, windowSeconds, adapter, budgetMs = REDIS_RATE_LIMIT_BUDGET_MS } = input;
  const store = adapter ?? getRedis();
  if (!store.isEnabled()) return null;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), budgetMs);
  });
  const call = Promise.resolve()
    .then(() => store.runScript(REDIS_RATE_LIMIT_SCRIPT, [key], [windowSeconds]))
    .then(readReply)
    .catch(() => null);

  try {
    const reply = await Promise.race([call, expired]);
    if (!reply) return null;
    const allowed = reply.count <= maxRequests;
    // A key with no usable window is answered with the full window rather than 0: a wait of "now" would invite the
    // caller to retry into the same refusal.
    const retryAfter = allowed ? 0 : Math.max(1, reply.ttl > 0 ? reply.ttl : windowSeconds);
    return { allowed, retryAfter, currentCount: reply.count, source: "redis" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
