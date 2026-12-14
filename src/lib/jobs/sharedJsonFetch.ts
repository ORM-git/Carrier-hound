/**
 * One request per URL while that request is in flight.
 *
 * Three surfaces read the category list and two modules read the capabilities
 * answer, and each of them mounted its own `fetch`. A signed-in /jobs load was
 * issuing /api/jobs/categories twice and /api/jobs/capabilities twice, with
 * identical URLs, in flight at the same moment (measured 13 Dec, both pairs
 * within 5ms of each other). On a constrained connection each duplicate spends
 * one of the browser's six per-host connection slots, which is a slot the feed
 * itself is queued behind.
 *
 * This coalesces only requests that overlap in time. It holds no resolved
 * value, so a later read is a fresh read: nothing about freshness, retries or
 * filter-keyed reads changes. The entry is dropped the moment the request
 * settles, so a caller's own retry issues a new request exactly as before.
 *
 * Deadlines, not abort signals (owner decision, 14 Dec). Before this, an entry whose request never settled stayed at
 * module scope forever, and every later reader - including the hook's own retry - joined the dead request, so the
 * years filter stayed unavailable until a page reload. The callers are hooks that cannot reliably hand an abort
 * signal down, so each call gets its own deadline instead:
 *  - every caller waits at most its own `deadlineMs` and then rejects, leaving the waiter list;
 *  - an entry is dropped when it has no waiters left, and as soon as anyone notices it has outlived
 *    SHARED_FETCH_MAX_AGE_MS;
 *  - a later reader never joins an entry older than that maximum age, which is what stops one bad request from
 *    poisoning every reader after it.
 * The request itself is not aborted: another reader may still be entitled to the answer.
 *
 * The only timer is each caller's deadline, cleared in the same scope that arms it (the `finally` in
 * waitWithDeadline), so nothing outlives the call that started it: scripts/test-lifecycle-cleanup.ts holds this file
 * to that. There is deliberately no max-age eviction timer - a module-scope timer that outlives its call is exactly
 * the leak that check flags, and eviction on the next interaction is the only moment it can be observed.
 */
const inflight = new Map<string, SharedEntry>();

/** How long one caller waits for the shared request before giving up on it. */
export const SHARED_FETCH_DEADLINE_MS = 10_000;
/** How long an in-flight entry may exist before no new reader is allowed to join it. */
export const SHARED_FETCH_MAX_AGE_MS = 30_000;

interface SharedEntry {
  promise: Promise<unknown>;
  startedAt: number;
  /** Callers still waiting on this entry. When it reaches zero the entry is dropped. */
  waiters: number;
}

/** Extra option on the RequestInit a caller already passes; it never reaches fetch(). */
export interface SharedFetchInit extends RequestInit {
  deadlineMs?: number;
}

function dropEntry(url: string, entry: SharedEntry): void {
  if (inflight.get(url) === entry) inflight.delete(url);
}

/** One caller's view of a shared entry: its own deadline, its own rejection, and its own place in the waiter list. */
async function waitWithDeadline<T>(url: string, entry: SharedEntry, deadlineMs: number): Promise<T> {
  entry.waiters += 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`shared request deadline after ${deadlineMs}ms`)), deadlineMs);
  });
  try {
    return await Promise.race([entry.promise as Promise<T>, deadline]);
  } finally {
    // Every path that settles this caller - answer, failure, or its own deadline - clears the timer here.
    if (timer !== undefined) clearTimeout(timer);
    entry.waiters -= 1;
    // Leave nothing behind: drop the entry when its last waiter leaves, and also when it has outlived the maximum age
    // and nobody could join it any more.
    if (entry.waiters <= 0 || Date.now() - entry.startedAt >= SHARED_FETCH_MAX_AGE_MS) dropEntry(url, entry);
  }
}

export function fetchJsonShared<T = unknown>(url: string, init?: SharedFetchInit): Promise<T> {
  const { deadlineMs = SHARED_FETCH_DEADLINE_MS, ...requestInit } = init ?? {};

  let entry = inflight.get(url);
  if (entry && Date.now() - entry.startedAt >= SHARED_FETCH_MAX_AGE_MS) {
    // Too old to join: a request that has outlived the maximum age may never settle, and joining it is exactly what
    // kept the years filter unavailable until reload. Drop it and start a fresh request.
    dropEntry(url, entry);
    entry = undefined;
  }

  if (!entry) {
    const created: SharedEntry = {
      promise: Promise.resolve(),
      startedAt: Date.now(),
      waiters: 0,
    };
    created.promise = (async (): Promise<T> => {
      const res = await fetch(url, requestInit);
      if (!res.ok) throw new Error(String(res.status));
      return (await res.json()) as T;
    })();
    const drop = () => dropEntry(url, created);
    created.promise.then(drop, drop);
    inflight.set(url, created);
    entry = created;
  }

  return waitWithDeadline<T>(url, entry, deadlineMs);
}

/** Test seam: forget anything in flight. */
export function resetSharedJsonFetch(): void {
  inflight.clear();
}
