/**
 * A pool of Groq API keys, for ingest-side AI enrichment.
 *
 * Shape: one key at a time, in order. Key #1 takes every call while it is healthy; a call moves to the next key
 * only when key #1 is cooling (it returned 429 and its Retry-After has not elapsed) or dead (it returned 401/403
 * and is out for the rest of the run). A key that has cooled off is preferred again as soon as it is ready,
 * because it is the lowest-numbered healthy key. There is no round-robin, no load spreading and no parallelism
 * between keys.
 *
 * Why not spread the work across keys: Groq's ceilings are per organisation, so several keys from the same
 * organisation are a fallback for failures, not extra capacity, and spreading calls across accounts is the
 * pattern Groq's acceptable-use policy names as orchestration between accounts. The pool exists so one
 * throttled or revoked key cannot take a run down - not so the run goes faster. A run's throughput is the
 * quota of the one account it is using.
 *
 * Two more rules this module exists to enforce:
 *   1. A key value never leaves it. There is no getter that returns a key: the caller passes a function, and the
 *      key is handed to that function for the length of one call. Nothing here logs, returns or stringifies a
 *      key, and `snapshot()` is safe to print. GitHub masks a secret's whole value in logs but not each key
 *      inside a comma-separated list, so a logged prefix would be a real leak of partial key material.
 *   2. Nothing here is fatal to a run. When every key is cooling, the caller gets a typed error carrying how
 *      long until the first one is ready, so the run can wait a little or fall back to rules and finish. A dry
 *      pool must never lose rows.
 *
 * Configuration: `GROQ_API_KEYS` (comma, semicolon, space or newline separated, trimmed and deduped) is read
 * first; otherwise the existing single `GROQ_API_KEY` (or `AI_PROVIDER_KEY` / `GROQ_KEY`) is used as a pool of
 * one.
 */

export type GroqKeySource = "pool" | "single" | "none";

export interface GroqKeysConfig {
  /** Deduped, in the order given. Never logged, never returned by the pool. */
  keys: string[];
  source: GroqKeySource;
}

/** Splits the configured secret into keys. Duplicates are dropped so one key cannot be tried twice per call. */
export function parseGroqKeys(env: Record<string, string | undefined>): GroqKeysConfig {
  const raw = env.GROQ_API_KEYS;
  if (typeof raw === "string" && raw.trim()) {
    const keys = [...new Set(raw.split(/[\s,;]+/).map((k) => k.trim()).filter(Boolean))];
    if (keys.length) return { keys, source: "pool" };
  }
  const single =
    env.GROQ_API_KEY?.trim() || env.AI_PROVIDER_KEY?.trim() || env.GROQ_KEY?.trim() || "";
  if (single) return { keys: [single], source: "single" };
  return { keys: [], source: "none" };
}

/** The only name a key is ever given outside this module. */
export const keyLabel = (index: number): string => `groq key #${index + 1}`;

export type GroqFailureKind = "rate_limited" | "auth" | "transient" | "fatal";

/**
 * How a failed call is classified. Reads the conventional fields of an HTTP-shaped error, so a caller can throw a
 * plain object with `status` and (optionally) `retryAfterMs` without depending on this module's types.
 */
export function classifyGroqFailure(err: unknown): { kind: GroqFailureKind; retryAfterMs: number | null } {
  const e = (err ?? {}) as { status?: unknown; statusCode?: unknown; retryAfterMs?: unknown; name?: unknown; message?: unknown };
  const status = typeof e.status === "number" ? e.status : typeof e.statusCode === "number" ? e.statusCode : null;
  const retryAfterMs = typeof e.retryAfterMs === "number" && Number.isFinite(e.retryAfterMs) && e.retryAfterMs >= 0 ? e.retryAfterMs : null;
  if (status === 429) return { kind: "rate_limited", retryAfterMs };
  if (status === 401 || status === 403) return { kind: "auth", retryAfterMs: null };
  if (status !== null && status >= 500) return { kind: "transient", retryAfterMs };
  if (status !== null && status >= 400) return { kind: "fatal", retryAfterMs: null };
  // No status: a network error, a timeout, a socket reset. Treated as transient, never as a bad key.
  if (e.name === "AbortError" || e.name === "TimeoutError" || /timeout|network|socket|ECONN/i.test(String(e.message ?? ""))) {
    return { kind: "transient", retryAfterMs };
  }
  return { kind: "fatal", retryAfterMs: null };
}

export interface GroqKeySnapshot {
  index: number;
  label: string;
  state: "ready" | "cooling" | "dead";
  readyInMs: number;
  inFlight: number;
  successes: number;
  rateLimited: number;
  authFailures: number;
  transientFailures: number;
}

export interface GroqKeyPoolSnapshot {
  source: GroqKeySource;
  /** Always "sticky": the pool tries keys in index order and never spreads a run across them. */
  ordering: "sticky";
  size: number;
  ready: number;
  cooling: number;
  dead: number;
  keys: GroqKeySnapshot[];
}

/** Every key is cooling: carries how long the caller would have to wait for the first one to come back. */
export class GroqKeysCoolingError extends Error {
  readonly earliestReadyInMs: number;
  constructor(earliestReadyInMs: number) {
    super(`all groq keys are rate limited; earliest ready in ${Math.max(0, Math.ceil(earliestReadyInMs))}ms`);
    this.name = "GroqKeysCoolingError";
    this.earliestReadyInMs = Math.max(0, earliestReadyInMs);
  }
}

/** No keys are configured at all: a configuration problem, not a rate limit, and never a reason to fail a run. */
export class GroqKeysMissingError extends Error {
  constructor() {
    super("no groq keys configured (set GROQ_API_KEYS, or GROQ_API_KEY)");
    this.name = "GroqKeysMissingError";
  }
}

/** Every key in the pool is dead (revoked or rejected): needs a human, so the caller should stop asking. */
export class GroqKeysDeadError extends Error {
  constructor(deadCount: number) {
    super(`all ${deadCount} groq keys were rejected (auth failure); check the keys before the next run`);
    this.name = "GroqKeysDeadError";
  }
}

interface KeyState {
  key: string;
  readyAt: number;
  dead: boolean;
  successes: number;
  rateLimited: number;
  authFailures: number;
  transientFailures: number;
  inFlight: number;
}

export interface GroqKeyPoolOptions {
  /** Injected clock, so cooldowns are testable without waiting. */
  now?: () => number;
  /** Injected sleep, so the transient retry delay is testable without waiting. */
  sleep?: (ms: number) => Promise<void>;
  /** A 429 without Retry-After cools for this long (default 20s), doubling per consecutive 429 up to maxCoolMs. */
  defaultCoolMs?: number;
  maxCoolMs?: number;
  /** How many times one key is retried on a 5xx or a network error before the call moves on. Default 1. */
  transientRetries?: number;
  /** Pause before a transient retry. Default 500ms. */
  transientRetryDelayMs?: number;
}

export class GroqKeyPool {
  private readonly keys: KeyState[];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly defaultCoolMs: number;
  private readonly maxCoolMs: number;
  private readonly transientRetries: number;
  private readonly transientRetryDelayMs: number;
  readonly source: GroqKeySource;

  private constructor(config: GroqKeysConfig, options: GroqKeyPoolOptions = {}) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.defaultCoolMs = options.defaultCoolMs ?? 20_000;
    this.maxCoolMs = options.maxCoolMs ?? 15 * 60_000;
    this.transientRetries = Math.max(0, options.transientRetries ?? 1);
    this.transientRetryDelayMs = Math.max(0, options.transientRetryDelayMs ?? 500);
    this.source = config.source;
    this.keys = config.keys.map((key) => ({
      key,
      readyAt: 0,
      dead: false,
      successes: 0,
      rateLimited: 0,
      authFailures: 0,
      transientFailures: 0,
      inFlight: 0,
    }));
  }

  static fromEnv(env: Record<string, string | undefined>, options: GroqKeyPoolOptions = {}): GroqKeyPool {
    return new GroqKeyPool(parseGroqKeys(env), options);
  }

  get size(): number {
    return this.keys.length;
  }

  /** Safe to log and to send to a run summary: labels and counters only, never a key. */
  snapshot(): GroqKeyPoolSnapshot {
    const now = this.now();
    const view = this.keys.map((k, i) => ({
      index: i,
      label: keyLabel(i),
      state: (k.dead ? "dead" : k.readyAt > now ? "cooling" : "ready") as "ready" | "cooling" | "dead",
      readyInMs: k.dead ? -1 : Math.max(0, k.readyAt - now),
      inFlight: k.inFlight,
      successes: k.successes,
      rateLimited: k.rateLimited,
      authFailures: k.authFailures,
      transientFailures: k.transientFailures,
    }));
    return {
      source: this.source,
      ordering: "sticky",
      size: this.keys.length,
      ready: view.filter((k) => k.state === "ready").length,
      cooling: view.filter((k) => k.state === "cooling").length,
      dead: view.filter((k) => k.state === "dead").length,
      keys: view,
    };
  }

  /**
   * Runs `fn` on the lowest-numbered healthy key, moving to the next key only when that one cannot take the call.
   *
   * - 429: that key cools for the Retry-After it returned (or a growing default) and the call moves to the next
   *   key at once. The cooled key is preferred again as soon as its cooldown ends.
   * - 401/403: that key is dead for the rest of the run and the call moves to the next key.
   * - 5xx / network: the same key is retried once (a provider fault is usually momentary and is not the key's
   *   fault), then the call moves to the next key.
   * - Any other 4xx: rethrown unchanged. A malformed request will not improve with a different key.
   *
   * Each key is tried at most once per call beyond its transient retry, so this cannot loop. When nothing is
   * ready the caller gets GroqKeysCoolingError (with the wait), GroqKeysDeadError, or GroqKeysMissingError - all
   * of which mean "fall back to rules for now", never "fail the run".
   */
  async run<T>(fn: (key: string, label: string) => Promise<T>): Promise<T> {
    if (this.keys.length === 0) throw new GroqKeysMissingError();
    const attempted = new Set<number>();
    let lastError: unknown = null;

    for (;;) {
      const index = this.nextReadyIndex(attempted);
      if (index === null) break;
      attempted.add(index);
      const state = this.keys[index];

      for (let tries = 0; ; tries++) {
        state.inFlight++;
        try {
          const result = await fn(state.key, keyLabel(index));
          state.successes++;
          state.readyAt = 0;
          return result;
        } catch (err) {
          const { kind, retryAfterMs } = classifyGroqFailure(err);
          if (kind === "fatal") throw err;
          lastError = err;
          if (kind === "rate_limited") {
            state.rateLimited++;
            const cool = Math.min(this.maxCoolMs, retryAfterMs ?? this.defaultCoolMs * Math.min(8, state.rateLimited));
            state.readyAt = this.now() + cool;
            break; // exhausted for now: the next key takes the call
          }
          if (kind === "auth") {
            state.authFailures++;
            state.dead = true;
            break; // out for the run
          }
          state.transientFailures++;
          if (tries >= this.transientRetries) break; // still failing: the next key takes the call
          if (this.transientRetryDelayMs > 0) await this.sleep(this.transientRetryDelayMs);
        } finally {
          state.inFlight--;
        }
      }
    }

    const now = this.now();
    const live = this.keys.filter((k) => !k.dead);
    if (live.length === 0) throw new GroqKeysDeadError(this.keys.length);
    const cooling = live.filter((k) => k.readyAt > now);
    if (cooling.length === live.length) {
      throw new GroqKeysCoolingError(Math.min(...cooling.map((k) => k.readyAt)) - now);
    }
    // Some key was ready but every attempt failed for a reason rotation cannot fix (transients). Surface the last one.
    throw lastError ?? new GroqKeysCoolingError(0);
  }

  /**
   * The lowest-numbered key that can take a call now, skipping dead keys, cooling keys and keys this call has
   * already tried. Deliberately index order, never least-recently-used or most-headroom: that is the sticky
   * shape, and it is what keeps a run on one account's quota.
   */
  private nextReadyIndex(attempted: Set<number>): number | null {
    const now = this.now();
    for (let i = 0; i < this.keys.length; i++) {
      if (attempted.has(i)) continue;
      const k = this.keys[i];
      if (k.dead || k.readyAt > now) continue;
      return i;
    }
    return null;
  }
}
