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
 */
const inflight = new Map<string, Promise<unknown>>();

export function fetchJsonShared<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const existing = inflight.get(url);
  if (existing) return existing as Promise<T>;

  const request = (async (): Promise<T> => {
    const res = await fetch(url, init);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as T;
  })();

  inflight.set(url, request);
  const drop = () => {
    if (inflight.get(url) === request) inflight.delete(url);
  };
  request.then(drop, drop);
  return request;
}

/** Test seam: forget anything in flight. */
export function resetSharedJsonFetch(): void {
  inflight.clear();
}
