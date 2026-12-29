/**
 * One `jobs` writer at a time, inside this process.
 *
 * Why this exists: the 09:17Z run (50606625720, one shard, `--concurrency 2`) failed with 364 write errors, every
 * one of them `canceling statement due to lock timeout` (55P03). The run's own two workers reach the same rows -
 * two boards for one employer, or a board and a feed row sharing an `apply_url` - and `updateExistingJobs` issues
 * five single-row UPDATEs at once per chunk, so a single healthy process is already up to ten sessions writing
 * `jobs`. Nothing in the run serialised them.
 *
 * A session advisory lock cannot do this job here: every write is one HTTP request to PostgREST, so the lock would
 * be taken on one pooled backend while the writes run on others, and the release could land on a third. The lock
 * would either not be seen by the writers or stay held on an idle backend forever. This gate is the part that can
 * be done in the process that owns the writes: a promise chain, so at most one statement is in flight, nothing can
 * leak, and nothing survives the process.
 *
 * What it does not cover: a writer outside this process. The live app, or Python ingest, holds row locks this gate
 * cannot see and cannot wait for. If the run still fails with 55P03 once every writer here is serialised, the
 * holder is one of those, and the answer at that point is a transaction-scoped advisory lock inside a
 * `SECURITY DEFINER` RPC that performs the write - the only shape of database lock that survives PostgREST.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export type JobsWriteOutcome<T> = { status: 'done'; value: T } | { status: 'deferred' };

/**
 * What the gate cost one source (29 Dec 2026).
 *
 * `write_ms` already says how long a source's writes took, but not how much of the single writer it consumed, and a
 * process-global counter cannot answer that once two workers share the gate: their statements land in the same
 * number. The store is per async context, so a source's own writes are counted for it however the pool interleaves.
 * `statements` is the count the gate ran for that source; `waitMs` is the time it spent queued behind another
 * source's writer, which is the serialisation cost the shard arithmetic is really paying.
 */
export interface JobsWriteScope {
  statements: number;
  waitMs: number;
}

export const jobsWriteScope = new AsyncLocalStorage<JobsWriteScope>();

export interface JobsWriteGateState {
  /** Statements in flight right now. Never above one once every write goes through the gate. */
  inFlight: number;
  /** The highest `inFlight` ever observed. The cell that says a write cannot bypass the gate reads this. */
  maxInFlight: number;
  /** Callers queued behind the current writer. */
  waiting: number;
  /** Statements that ran. */
  statements: number;
  /** Statements that never started because the writer ahead of them held the gate past the wait bound. */
  deferredStatements: number;
  /** Rows those deferred statements carried, so the summary can say how much was left for the next visit. */
  deferredRows: number;
}

export const jobsWriteGate: JobsWriteGateState = {
  inFlight: 0,
  maxInFlight: 0,
  waiting: 0,
  statements: 0,
  deferredStatements: 0,
  deferredRows: 0,
};

/**
 * How long a write may wait for the gate before it is deferred instead. A statement that cannot start in ninety
 * seconds means the writer ahead of it is not slow, it is stuck; waiting longer turns one stuck statement into a
 * shard that runs out of clock. Mutable so a test drives the deferred path without spending the wait.
 */
export const jobsWriteGatePolicy = { maxWaitMs: 90_000 };

/** The tail of the chain: resolves when the writer ahead has released. Always settled, never rejected. */
let tail: Promise<void> = Promise.resolve();

export function resetJobsWriteGate(): void {
  tail = Promise.resolve();
  jobsWriteGate.inFlight = 0;
  jobsWriteGate.maxInFlight = 0;
  jobsWriteGate.waiting = 0;
  jobsWriteGate.statements = 0;
  jobsWriteGate.deferredStatements = 0;
  jobsWriteGate.deferredRows = 0;
  jobsWriteGatePolicy.maxWaitMs = 90_000;
}

/**
 * Run one `jobs` write with the gate held, or defer it if the writer ahead does not let go inside the bound.
 *
 * The release is in a `finally`, so a statement that throws releases the gate the same way one that returns does.
 * That is the property the second cell pins: an exception must not wedge every write after it.
 */
export async function jobsWrite<T>(
  // The work is whatever the caller returns: usually a supabase-js PostgrestFilterBuilder, which is thenable and not a
  // Promise, and typed `any` at these call sites. `Awaited<T>` keeps that shape - typing this as Promise<T> inferred
  // `unknown` at every site whose client is `any`, and the results then had no `.data`/`.error` to read.
  work: () => T,
  opts: { rows?: number; maxWaitMs?: number } = {}
): Promise<JobsWriteOutcome<Awaited<T>>> {
  const waitStart = Date.now();
  const rows = opts.rows ?? 0;
  const maxWaitMs = opts.maxWaitMs ?? jobsWriteGatePolicy.maxWaitMs;
  const previous = tail;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The next caller waits for our release. `previous` never rejects, and `held` always resolves in the finally
  // below, so the chain cannot break - a broken chain would serialise nothing while still counting as a gate.
  tail = previous.then(() => held);

  jobsWriteGate.waiting++;
  const turn = await new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(false);
    }, maxWaitMs);
    // The timer is cleared the moment the turn arrives, so it never outlives its wait. It is deliberately not
    // unref'd: an unref'd timer lets the event loop empty while a caller is still waiting on it, and the process
    // then exits with the write neither run nor deferred.
    previous.then(() => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(true);
    });
  });
  jobsWriteGate.waiting--;

  if (!turn) {
    // Hand the turn straight on, or every caller behind us waits for a write that never happened.
    release();
    jobsWriteGate.deferredStatements++;
    jobsWriteGate.deferredRows += rows;
    return { status: 'deferred' };
  }

  jobsWriteGate.inFlight++;
  if (jobsWriteGate.inFlight > jobsWriteGate.maxInFlight) jobsWriteGate.maxInFlight = jobsWriteGate.inFlight;
  jobsWriteGate.statements++;
  const scope = jobsWriteScope.getStore();
  if (scope) {
    scope.statements++;
    scope.waitMs += Date.now() - waitStart;
  }
  try {
    return { status: 'done', value: await work() };
  } finally {
    jobsWriteGate.inFlight--;
    release();
  }
}
