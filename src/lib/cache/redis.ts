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
   * One SCAN page. Best-effort like every other call: a disabled adapter or a failure returns an empty page
   * with cursor "0", which callers must read as "nothing more to scan", not as "the keyspace is empty".
   */
  scan(pattern: string, cursor?: string, count?: number): Promise<{ cursor: string; keys: string[] }>;
  /** DEL with several keys in one call; returns how many were deleted (0 when disabled/failed). */
  delMany(keys: string[]): Promise<number>;
  /** True when a real backend is configured (not when it is merely reachable). */
  isEnabled(): boolean;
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
  async scan(): Promise<{ cursor: string; keys: string[] }> { return { cursor: "0", keys: [] }; }
  async delMany(): Promise<number> { return 0; }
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
      const path = args.map((a) => encodeURIComponent(String(a))).join("/");
      const res = await this.fetchImpl(`${this.base}/${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}` },
      });
      if (!res.ok) throw new Error(`redis HTTP ${res.status}`);
      const body = (await res.json()) as { result?: unknown; error?: string };
      if (body.error) throw new Error(`redis error: ${body.error}`);
      return { result: body.result ?? null, failed: false };
    } catch (err) {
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

  async scan(pattern: string, cursor = "0", count = 200): Promise<{ cursor: string; keys: string[] }> {
    const safeCount = Number.isSafeInteger(count) && count > 0 && count <= 1000 ? count : 200;
    // call() encodes each argument; encodeURIComponent leaves `*` alone, which is exactly what a MATCH
    // pattern needs in the path, so the pattern is passed through unmodified.
    const r = await this.call(["SCAN", cursor, "MATCH", pattern, "COUNT", safeCount]);
    // Upstash returns [nextCursor, [keys...]]; anything else is treated as the end of the scan.
    if (!Array.isArray(r) || r.length !== 2 || !Array.isArray(r[1])) return { cursor: "0", keys: [] };
    const next = String(r[0] ?? "0");
    const keys = (r[1] as unknown[]).filter((k): k is string => typeof k === "string");
    return { cursor: next, keys };
  }

  async delMany(keys: string[]): Promise<number> {
    if (!Array.isArray(keys) || keys.length === 0) return 0;
    const r = await this.call(["DEL", ...keys]);
    const n = typeof r === "string" ? Number(r) : r;
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
  }
}

/**
 * Resolve the process-wide adapter. Noop unless BOTH env vars are set;
 * the result is memoized per env configuration (tests construct their own).
 */
let memo: { url: string; token: string; adapter: RedisAdapter } | null = null;

export function getRedis(opts: RedisOptions = {}): RedisAdapter {
  const url = opts.url ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = opts.token ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return new NoopRedis();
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
