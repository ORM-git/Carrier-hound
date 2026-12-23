/**
 * Token-budget pacing for the extraction provider.
 *
 * Measured on the live worker, 23 Dec 2026, run 51230395640: one row costs about 1,596 tokens (27,710 in + 12,199 out
 * over 25 rows), and Groq's free tier allows 8,000 tokens a minute per key. The worker was pushing that batch through in
 * 49 seconds - roughly 49,000 tokens a minute - so every key answered 429 inside the first minute and the run stopped
 * after 15 rows with `provider: groq: every key refused the request (last 429)`.
 *
 * So the limit is a budget, not a failure to retry: about five rows a minute per key, ten with two keys. This pacer
 * spends against that budget BEFORE the call and rotates to the next key when one is spent, instead of waiting for a
 * 429 and treating it as an outage. A 25-row run then takes about two and a half minutes, well inside the job's
 * 25-minute timeout, and no request is ever spent discovering a limit we can compute.
 *
 * It deliberately does not know about the daily request cap (100 a day per key on the same tier): a run cannot see the
 * day, and pacing a run cannot fix a daily ceiling. That belongs to the schedule, not to this class.
 */
export interface PaceOptions {
  keys: string[];
  /** Tokens one row is expected to cost. Measured 1,596; the estimate is rounded up on purpose. */
  tokensPerRow?: number;
  /** Tokens a key may spend in one window. Groq's free tier reports 8,000. */
  perKeyWindowTokens?: number;
  windowMs?: number;
}

interface KeyState {
  spent: number;
  windowStartedAt: number;
}

export class TokenPacer {
  private readonly keys: string[];
  private readonly tokensPerRow: number;
  private readonly perKeyWindowTokens: number;
  private readonly windowMs: number;
  private readonly state: KeyState[];
  public waitedMs = 0;

  constructor(opts: PaceOptions) {
    this.keys = opts.keys;
    this.tokensPerRow = opts.tokensPerRow ?? 1_600;
    this.perKeyWindowTokens = opts.perKeyWindowTokens ?? 8_000;
    this.windowMs = opts.windowMs ?? 60_000;
    this.state = this.keys.map(() => ({ spent: 0, windowStartedAt: Date.now() }));
  }

  /** Rows this pacer can put through per minute across every key, at the measured cost. */
  rowsPerMinute(): number {
    return Math.floor((this.perKeyWindowTokens * this.keys.length) / this.tokensPerRow);
  }

  /**
   * The key to use next, and how long to wait before using it. The caller sleeps, then calls the provider with that key
   * FIRST and the rest as fallbacks, so a 429 still costs nothing.
   */
  next(now = Date.now()): { key: string; waitMs: number; fallbacks: string[] } {
    if (this.keys.length === 0) throw new Error('no provider keys configured: set GROQ_API_KEYS');
    let bestIndex = -1;
    let bestWait = Number.POSITIVE_INFINITY;
    for (let i = 0; i < this.keys.length; i++) {
      const s = this.state[i];
      const elapsed = now - s.windowStartedAt;
      if (elapsed >= this.windowMs) {
        s.spent = 0;
        s.windowStartedAt = now;
      }
      const headroom = this.perKeyWindowTokens - s.spent;
      const wait = headroom >= this.tokensPerRow ? 0 : this.windowMs - elapsed;
      if (wait < bestWait) {
        bestWait = wait;
        bestIndex = i;
      }
    }
    const key = this.keys[bestIndex];
    const waitMs = Math.max(0, bestWait);
    this.waitedMs += waitMs;
    this.state[bestIndex].windowStartedAt = now + waitMs;
    this.state[bestIndex].spent = 0;
    return { key, waitMs, fallbacks: this.keys.filter((_, i) => i !== bestIndex) };
  }

  /** Record what the call actually cost, once the provider reports usage. */
  record(key: string, tokens: number): void {
    const i = this.keys.indexOf(key);
    if (i < 0) return;
    this.state[i].spent += Math.max(tokens, this.tokensPerRow);
  }
}

export function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
