/**
 * Deadlock detection and the one retry's delay, shared by the two writers that can deadlock each other.
 *
 * Owner, 25 Dec 2026, ahead of 29 Dec when 520,854 rows reach their expiry date. cleanup's expiry update locks up to
 * 200 narrow rows per statement in scan order (`.in('id', chunk)`); an ingest batch locks its rows in payload order.
 * Overlap on two or more rows in opposite order is a deadlock, and Postgres resolves it by aborting one statement with
 * `40P01`. That code is not in ingest's `isRetryableWriteError`, which matches `55P03` and `57014` only, so today a
 * deadlock is never retried: one aborted statement per event, on the one day the table is never idle.
 *
 * What lives here is only the predicate and the delay. The RETRY is deliberately not a shared helper: it is written at
 * the two call sites that know their own statement is idempotent - ingest's batch upsert (onConflict
 * 'source,source_job_id') and cleanup's expiry chunk update. A retry wrapped around an unknown statement is how a
 * counter gets incremented twice.
 *
 * 40001 (serialization failure) is a different class with different rules and is NOT covered here.
 */

import { withJitter } from "../reliability/jitter";

/** Postgres aborted this statement as the loser of a deadlock. */
export function isDeadlockError(e: any): boolean {
  if (!e) return false;
  if (e.code === "40P01" || String(e.code) === "40P01") return true;
  return typeof e.message === "string" && e.message.toLowerCase().includes("deadlock detected");
}

/**
 * Jittered 150-500ms before the single retry.
 *
 * Deliberately short - unlike the lock-timeout path's six seconds, which has to outlast another writer's hold - because
 * Postgres has already aborted the loser and the winner is running: there is nothing to wait out, only an ordering to
 * break. Deliberately jittered, because the loser re-entering at the same instant re-deadlocks on the same rows.
 *
 * Mutable so a test can drive the retry without spending the wait.
 */
export const deadlockRetry: { minMs: number; maxMs: number; random?: () => number } = { minMs: 150, maxMs: 500 };

/**
 * The delay, from the shared jitter helper rather than a second RNG here: `withJitter` already owns the allowlisted
 * random source and its bounds, and its RNG is injectable, which is what a test pins when it sets minMs = maxMs = 0.
 * A symmetric fraction around the midpoint reproduces [minMs, maxMs] exactly.
 */
export function deadlockRetryDelayMs(): number {
  const { minMs, maxMs } = deadlockRetry;
  if (!(maxMs > minMs)) return Math.max(0, Math.round(minMs));
  const mid = (minMs + maxMs) / 2;
  const fraction = Math.min((maxMs - minMs) / (maxMs + minMs), 0.999);
  return withJitter(mid, { fraction, rand: deadlockRetry.random });
}
