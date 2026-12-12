/**
 * src/lib/jobs/tierFanout.ts
 *
 * Runs the tier-continuation queries with bounded concurrency while keeping the sequential result exactly.
 *
 * The feed's tier cascade (route.ts) used to await one full pool query per relaxation, in declared order. For a
 * short gated pool that is up to eight sequential round trips of the same 1,000-row query, which is where a
 * resume request's seconds went: the query itself is ~191ms, the worker-side ranking is ~26ms, and the rest was
 * wall time spent waiting between them.
 *
 * Running them concurrently changes no result, because each tier is an independent query whose rows are composed
 * afterwards in declared order. This module keeps the sequential contract exactly:
 *
 * - `onTier` is called in declared order, never in completion order.
 * - The coverage check (`covered`) runs before each tier's rows are applied, exactly where the sequential loop
 *   checked it before launching the next query. A tier that would not have run does not contribute, even if its
 *   query already finished.
 * - The first timeout or error stops the cascade and reports `ok: false`, which the route treats as "serve the
 *   strict pool". Later tiers in the same wave may already have run; their rows are discarded, so the composed
 *   output is identical to the sequential version.
 */

export type TierQueryOutcome<T, M = unknown> =
  /**
   * `meta` travels from the query to `apply` untouched: whatever the query decided from (the tier's answer set,
   * a clock read, a counter), apply gets the same value rather than recomputing it. Recomputing is how a ranking
   * ends up running against different inputs than the query that produced the rows.
   */
  | { kind: "ok"; rows: T[]; meta?: M }
  | { kind: "timeout" }
  | { kind: "error"; error: { message?: string } | unknown };

export interface TierFanoutOptions<T, M = unknown> {
  /** Relaxtion keys in declared order. */
  order: readonly string[];
  /** Run one tier's query. Must not mutate shared state: results are applied in declared order by the caller. */
  query: (relaxation: string, index: number) => Promise<TierQueryOutcome<T, M>>;
  /** Apply one tier's rows, with the `meta` its own query returned. Called in declared order, only for tiers the sequential loop would have reached. */
  apply: (relaxation: string, index: number, rows: T[], meta: M | undefined) => void;
  /** True once the composed pools already cover this page; the sequential loop stopped before the next query. */
  covered: () => boolean;
  /** How many tier queries may be in flight at once. 1 reproduces the sequential loop exactly. */
  concurrency: number;
  /** Called when a tier times out or errors, for the route's log line. */
  onFailure?: (relaxation: string, index: number, outcome: Exclude<TierQueryOutcome<T, M>, { kind: "ok" }>) => void;
}

export interface TierFanoutResult {
  /** False when a tier timed out or failed: the caller must serve the strict pool only. */
  ok: boolean;
  /** How many tier queries were actually issued. */
  queriesRun: number;
}

export async function runTierFanout<T, M = unknown>(options: TierFanoutOptions<T, M>): Promise<TierFanoutResult> {
  const { order, query, apply, covered, onFailure } = options;
  const concurrency = Math.max(1, Math.floor(options.concurrency));
  let queriesRun = 0;

  for (let start = 0; start < order.length; start += concurrency) {
    if (covered()) return { ok: true, queriesRun };
    const wave = order.slice(start, start + concurrency);
    const outcomes = await Promise.all(
      wave.map((relaxation, offset) => {
        queriesRun++;
        return query(relaxation, start + offset);
      }),
    );
    for (let offset = 0; offset < wave.length; offset++) {
      // Same check the sequential loop made at the top of each iteration.
      if (covered()) return { ok: true, queriesRun };
      const relaxation = wave[offset];
      const index = start + offset;
      const outcome = outcomes[offset];
      if (outcome.kind !== "ok") {
        onFailure?.(relaxation, index, outcome);
        return { ok: false, queriesRun };
      }
      apply(relaxation, index, outcome.rows, outcome.meta);
    }
  }
  return { ok: true, queriesRun };
}
