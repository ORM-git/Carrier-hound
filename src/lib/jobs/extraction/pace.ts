/**
 * Token-budget pacing for the extraction provider.
 *
 * Measured on the live worker, 23 Dec 2026, run 51230395640: one row costs about 1,596 tokens (27,710 in + 12,199 out
 * over 25 rows), and Groq's free tier allows 8,000 tokens a minute per key. That run pushed the batch through in 49
 * seconds - roughly 49,000 tokens a minute - so every key answered 429 inside the first minute and the run stopped
 * after 15 rows with `provider: groq: every key refused the request (last 429)`.
 *
 * The limit is therefore a budget to spend, not a failure to retry. About five rows a minute per key, ten with two
 * keys. This pacer spends against that budget BEFORE the call and rotates to the key with headroom, instead of firing
 * the batch and collecting refusals: a 25-row run takes about two and a half minutes, well inside the job's timeout,
 * and no request is spent discovering a limit we can compute.
 *
 * It deliberately knows nothing about the daily request cap (100 a day per key on the same tier): a run cannot see the
 * day, and pacing a run cannot fix a daily ceiling. That belongs to the schedule, not to this class.
 */
export interface PaceOptions {
  keys: string[];
  /** Tokens one row is expected to cost. Measured 1,596; rounded up on purpose. */
  tokensPerRow?: number;
  /** Tokens a key may spend in one window. Groq's free tier reports 8,000. */
  perKeyWindowTokens?: number;
  windowMs?: number;
  /** Injected clock, so a cell can hold the budget without waiting a real minute. */
  now?: () => number;
}

interface KeyState {
  windowStartedAt: number;
  spent: number;
}

export class TokenPacer {
  private readonly keys: string[];
  private readonly tokensPerRow: number;
  private readonly perKeyWindowTokens: number;
  private readonly windowMs: number;
  private readonly state: KeyState[];
  private readonly clock: () => number;
  /** Total time this pacer has told a caller to wait, for the run summary. */
  public waitedMs = 0;

  constructor(opts: PaceOptions) {
    this.keys = opts.keys;
    this.tokensPerRow = opts.tokensPerRow ?? 1_600;
    this.perKeyWindowTokens = opts.perKeyWindowTokens ?? 8_000;
    this.windowMs = opts.windowMs ?? 60_000;
    this.clock = opts.now ?? Date.now;
    this.state = this.keys.map(() => ({ windowStartedAt: this.clock(), spent: 0 }));
  }

  /** Rows this pacer can put through per minute across every key, at the expected cost. */
  rowsPerMinute(): number {
    if (this.keys.length === 0) return 0;
    return Math.floor((this.perKeyWindowTokens * this.keys.length) / this.tokensPerRow);
  }

  /** The most rows worth claiming for a run of `minutes`, so a run never takes on more than it can write. */
  batchCap(minutes: number): number {
    return Math.max(1, this.rowsPerMinute() * Math.max(1, Math.floor(minutes)));
  }

  /**
   * The key to use next and how long to wait before using it. One row's cost is reserved on that key here, so two
   * calls in a row cannot both spend the same headroom. The caller sleeps `waitMs`, then calls the provider with
   * `key` first and `fallbacks` after it, so a refusal still costs nothing.
   */
  next(now = this.clock()): { key: string; waitMs: number; fallbacks: string[] } {
    let bestIndex = 0;
    let bestWait = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.keys.length; i += 1) {
      const state = this.state[i];
      if (now - state.windowStartedAt >= this.windowMs) {
        state.spent = 0;
        state.windowStartedAt = now;
      }
      const headroom = this.perKeyWindowTokens - state.spent;
      const wait = headroom >= this.tokensPerRow ? 0 : this.windowMs - (now - state.windowStartedAt);
      if (wait < bestWait) {
        bestWait = wait;
        bestIndex = i;
      }
    }

    const waitMs = Math.max(0, Math.ceil(bestWait));
    const chosen = this.state[bestIndex];
    if (waitMs > 0) {
      // The window we are waiting for starts when the wait ends, not when it began.
      chosen.spent = 0;
      chosen.windowStartedAt = now + waitMs;
    }
    chosen.spent += this.tokensPerRow;
    this.waitedMs += waitMs;

    return {
      key: this.keys[bestIndex],
      waitMs,
      fallbacks: this.keys.filter((_, i) => i !== bestIndex),
    };
  }

  /** What the call actually cost, replacing the reservation made for it. */
  record(key: string, tokens: number): void {
    const index = this.keys.indexOf(key);
    if (index < 0) return;
    const state = this.state[index];
    state.spent = Math.max(0, state.spent - this.tokensPerRow + Math.max(0, tokens));
  }

  /**
   * A key that answered 429 is spent for its window whatever the arithmetic said: the provider's count is the one that
   * decides, and a key we believe has headroom but that refuses is headroom we do not have.
   */
  noteRefusal(key: string, waitMs: number, now = this.clock()): void {
    const index = this.keys.indexOf(key);
    if (index < 0) return;
    const state = this.state[index];
    state.spent = this.perKeyWindowTokens;
    state.windowStartedAt = now + Math.max(0, waitMs);
  }
}

export function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
