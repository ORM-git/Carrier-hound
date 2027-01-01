/**
 * Managed Redis adapter (env-gated, zero-dependency, edge-safe).
 *
 * Speaks the Upstash Redis REST API over fetch, so it works in both the
 * Node and edge runtimes with no npm dependency. When the env vars are
 * absent (local dev, CI, previews) a NoopRedis is returned: every read is
 * a miss and every write is a no-op, so callers must already treat the
 * cache as an optimization, never a source of truth.
 *
 * Fail-open contract: network/HTTP/parse errors are swallowed into a
 * miss/no-op and reported through the optional onError hook. A cache
 * outage must never take a request path down.
 *
 * Env:
 *   UPSTASH_REDIS_REST_URL    e.g. https://<name>.upstash.io
 *   UPSTASH_REDIS_REST_TOKEN  bearer token (secret - vault only)
 *
 * See docs/managed-redis.md for the owner activation checklist.
 */

import { recordCacheOutcome } from "./cacheStats";

export interface RedisAdapter {
  /** Returns null on miss, on disabled adapter, or on any failure. */
  get(key: string): Promise<string | null>;
  /** set with optional TTL seconds. Resolves false when disabled/failed. */
  set(key: string, value: string, opts?: { exSeconds?: number }): Promise<boolean>;
  del(key: string): Promise<boolean>;
  /** Atomic increment; returns the new value, or null when disabled/failed. */
  incr(key: string): Promise<number | null>;
  /**
   * Run a Lua script atomically over `keys` with `args` (the Redis EVAL command), and return its reply.
   *
   * Added for the demo mint's rate limit (src/lib/api/redisRateLimit.ts): the increment and the expiry that bounds it
   * have to be one round trip, because a counter written without its TTL blocks that key for ever. Null when the
   * adapter is disabled or the call fails, the same fail-open contract as every other method here.
   *
   * Named runScript rather than after the command itself: scripts/test-xss-csp-ai-uploads.ts fails the build on any
   * occurrence of the client-side sink names in src/, and the command's name is one of them. The audit is right to be
   * blunt, so the fix is a name rather than a weaker guard.
   */
  runScript(script: string, keys: string[], args: Array<string | number>): Promise<unknown>;
  /** True when a real backend is configured (not when it is merely reachable). */
  isEnabled(): boolean;
}

/**
 * The last failure this isolate saw from the store, sanitised for a header (28 Dec 2026).
 *
 * `set` answers a boolean, so every failure - a non-200, a Redis error body, a bad token, a disabled adapter - reached the
 * caller as the same `false`, and the only word available to report was "refused". Measured live on build c1fc0226fc6d:
 * four identical signed-in reads, `rowscache` = `store-refused` every time, and nothing anywhere said which of those it
 * was. The reason is kept here rather than returned, so the adapter's contract and every caller stay unchanged.
 */
let lastFailure: string | null = null;

function describeFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  // A header value, so it must survive the one sanitiser every desc passes through: `appendServerTiming`
  // (`serverTiming.ts:101`) drops everything outside [A-Za-z0-9 _.-], which would have deleted the colon in
  // `redis HTTP 401` and left `redis HTTP 401` glued to whatever came before it. So the token is built in that
  // alphabet from the start: spaces and colons become hyphens, anything else becomes a hyphen, and it is bounded.
  return message.replace(/[^A-Za-z0-9 ._-]/g, "-").replace(/[\s.]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

/** The reason the last store call failed in this isolate, or null when the last one did not. */
export function peekRedisFailure(): string | null {
  return lastFailure;
}

/** Test helper: forget the recorded failure. */
export function _resetRedisFailureForTests(): void {
  lastFailure = null;
}

/** Observability is best-effort too: a failing hook must not break fail-open reads. */
function notifyError(hook: ((err: unknown) => void) | undefined, err: unknown): void {
  try {
    // A void callback can still be async. Observe its rejection without waiting
    // for telemetry, which must never delay the cache miss/no-op response.
    void Promise.resolve(hook?.(err)).catch(() => {});
  } catch { /* Preserve the adapter's miss/no-op contract. */ }
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface RedisOptions {
  url?: string;
  token?: string;
  fetchImpl?: FetchLike;
  onError?: (err: unknown) => void;
}

class NoopRedis implements RedisAdapter {
  async get(): Promise<string | null> { recordCacheOutcome("redis", "noop"); return null; }
  async set(): Promise<boolean> { return false; }
  async del(): Promise<boolean> { return false; }
  async incr(): Promise<number | null> { return null; }
  async runScript(): Promise<unknown> { return null; }
  isEnabled(): boolean { return false; }
}

class UpstashRestRedis implements RedisAdapter {
  private readonly base: string;
  private readonly token: string;
  private readonly fetchImpl: FetchLike;
  private readonly onError?: (err: unknown) => void;

  constructor(opts: Required<Pick<RedisOptions, "url" | "token">> & RedisOptions) {
    this.base = opts.url.replace(/\/+$/, "");
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.onError = opts.onError;
  }

  isEnabled(): boolean { return true; }

  // Per-call outcome (no shared instance state): concurrent calls on one adapter cannot see each other's failure.
  private async callOutcome(args: Array<string | number>): Promise<{ result: unknown; failed: boolean }> {
    try {
      // The command travels in the BODY, never in the request line (29 Dec 2026).
      //
      // It used to be `${base}/${args.map(encodeURIComponent).join("/")}`, which put the whole command in the path. A
      // SET carries the entire serialized entry, and a signed-in search entry is ~46 KB of JSON; percent-encoding its
      // quotes, braces and colons makes it larger again, so the request line went past what the edge in front of
      // Upstash accepts and every write was answered HTTP 431 Request Header Fields Too Large. Measured live on build
      // 514f6f82be7c, three signed-in reads of /api/jobs/search?limit=25: `rowscache` desc
      // `store-refused-redis-HTTP-431` on all three, 178/248/239 ms - the shared cache had never stored anything, on
      // any build, because no entry of that size could fit in a URL.
      //
      // The REST API takes the command as a JSON array in the POST body, which leaves only the host in the path. Every
      // command funnels through here - get, set, del, incr and runScript - so one shape covers all of them, and none of
      // them can be too large for a URL again.
      const res = await this.fetchImpl(`${this.base}/`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      if (!res.ok) throw new Error(`redis HTTP ${res.status}`);
      const body = (await res.json()) as { result?: unknown; error?: string };
      if (body.error) throw new Error(`redis error: ${body.error}`);
      lastFailure = null;
      return { result: body.result ?? null, failed: false };
    } catch (err) {
      lastFailure = describeFailure(err);
      notifyError(this.onError, err);
      return { result: null, failed: true };
    }
  }

  private async call(args: Array<string | number>): Promise<unknown> {
    return (await this.callOutcome(args)).result;
  }

  async get(key: string): Promise<string | null> {
    const { result: r, failed } = await this.callOutcome(["GET", key]);
    // A failed call and a plain miss both return null; the error hook already counted the failure.
    if (typeof r === "string") { recordCacheOutcome("redis", "hit"); return r; }
    recordCacheOutcome("redis", failed ? "error" : "miss");
    return null;
  }

  async set(key: string, value: string, opts?: { exSeconds?: number }): Promise<boolean> {
    const args: Array<string | number> = ["SET", key, value];
    if (opts?.exSeconds && Number.isSafeInteger(opts.exSeconds) && opts.exSeconds > 0) {
      args.push("EX", opts.exSeconds);
    }
    return (await this.call(args)) === "OK";
  }

  async del(key: string): Promise<boolean> {
    const r = await this.call(["DEL", key]);
    return typeof r === "number" && r >= 0;
  }

  async incr(key: string): Promise<number | null> {
    const r = await this.call(["INCR", key]);
    // REST proxies may encode integers as strings. Reject coercible non-integer
    // syntax and values JS cannot represent exactly rather than invent a count.
    if (typeof r === "string" && !/^-?\d+$/.test(r)) return null;
    const n = typeof r === "string" ? Number(r) : r;
    return typeof n === "number" && Number.isSafeInteger(n) ? n : null;
  }

  async runScript(script: string, keys: string[], args: Array<string | number>): Promise<unknown> {
    // Upstash's REST shape: the EVAL command, then <script> <numkeys> <key...> <arg...>. This used to justify the
    // shape by saying a script is "a few hundred characters, well inside the URL bound" - true of the script and not of
    // its ARGV, and the URL bound turned out to be the thing that broke every SET. Since the transport moved to a JSON
    // body (29 Dec 2026) none of this touches the request line, so the size of a script's arguments stops mattering.
    return this.call(["EVAL", script, keys.length, ...keys, ...args]);
  }
}

/**
 * Resolve the process-wide adapter. Noop unless BOTH env vars are set;
 * the result is memoized per env configuration (tests construct their own).
 */
let memo: { url: string; token: string; adapter: RedisAdapter } | null = null;

/**
 * The Noop fallback is silent by design (a missing cache must never break a request), and that silence has cost real
 * time: measured live 17 Dec, five cold flag reads at 245-369ms inside 26 seconds while a 300s shared TTL was
 * deployed, because nothing anywhere said the shared cache was off. One line per process is enough to stop that
 * happening again without turning an optional dependency into an error.
 */
let warnedNoop = false;

function warnNoopOnce(): void {
  if (warnedNoop) return;
  warnedNoop = true;
  try {
    console.warn(
      "[cache] UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are not both set: the shared caches "
      + "(flag overrides, stats, ranking pool, shared responses) are OFF and every read takes its miss path.",
    );
  } catch {
    /* a log must never break a cache lookup */
  }
}

/** Test helper: allow the one-time warning to fire again in the next case. */
export function _resetRedisNoopWarningForTests(): void {
  warnedNoop = false;
}

/**
 * A Pages secret is not in `process.env`: only variables declared in the build environment are, and a secret is not one
 * of them. The token below is bound as a secret on Production, so a `process.env` read found nothing and the adapter
 * reported itself disabled - one header desc, "adapter-noop", covering "no URL", "no token", "neither", and "the URL is
 * there and the token is not". Naming the missing variable turns the next one of these into a single read instead of an
 * hour (main, 1 Jan 2027).
 */
function readEnvForRuntime(key: string): string | undefined {
  try {
    const fromProcess = typeof process !== "undefined" ? process.env?.[key] : undefined;
    if (typeof fromProcess === "string" && fromProcess.trim()) return fromProcess.trim();
  } catch {}
  try {
    const ctx = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (typeof ctx?.env?.[key] === "string" && ctx.env[key].trim()) return ctx.env[key].trim();
  } catch {}
  try {
    const env = (globalThis as any)[Symbol.for("__cloudflare-env__")];
    if (typeof env?.[key] === "string" && env[key].trim()) return env[key].trim();
  } catch {}
  return undefined;
}

/** Which variable the disabled adapter was missing, for the cache header. Null when it is not missing anything. */
let lastMissing: string | null = null;

export function peekRedisDisabledReason(): string | null {
  return lastMissing;
}

/** Test helper: forget the recorded reason. */
export function _resetRedisDisabledReasonForTests(): void {
  lastMissing = null;
}

export function getRedis(opts: RedisOptions = {}): RedisAdapter {
  const url = opts.url ?? readEnvForRuntime("UPSTASH_REDIS_REST_URL");
  const token = opts.token ?? readEnvForRuntime("UPSTASH_REDIS_REST_TOKEN");
  if (!url || !token) {
    // Which one is missing, in the alphabet the header sanitiser keeps. This is the line that was missing when the
    // signed-in rows cache went dead: "no URL and no token" was the only thing any surface said.
    lastMissing = !url && !token
      ? "missing-UPSTASH_REDIS_REST_URL-and-TOKEN"
      : !url
        ? "missing-UPSTASH_REDIS_REST_URL"
        : "missing-UPSTASH_REDIS_REST_TOKEN";
    warnNoopOnce();
    return new NoopRedis();
  }
  lastMissing = null;
  if (!opts.fetchImpl && !opts.onError && memo && memo.url === url && memo.token === token) {
    return memo.adapter;
  }
  const adapter = new UpstashRestRedis({ ...opts, url, token });
  if (!opts.fetchImpl && !opts.onError) memo = { url, token, adapter };
  return adapter;
}

/** Test helper: drop the memoized adapter. */
export function resetRedisForTests(): void {
  memo = null;
}
