/**
 * Reading the shared Redis call log in tests (23 Dec).
 *
 * Several harnesses record every call the route makes through `getRedis` and then assert on the set. Those assertions
 * were written when the ranked list was the only thing in that channel, so they compare the WHOLE list - which means
 * they do not assert "the ranking cache did nothing", they assert "nothing new was ever added anywhere". The first new
 * cache (the feed's prepool cache, `cm:prepool:`) turned ten of them red for a change that was working correctly.
 *
 * A test that enumerates a shared side-effect channel has to name the part of it that belongs to the thing under test.
 * These helpers are that naming, in one place, so the next cache costs one line here rather than a red suite and a
 * diagnosis.
 */

/** The shared ranked-list cache's keys (`buildRankedListKey`). */
export const RANKING_NAMESPACE = "cc:v1:ranking:";
/** The feed's prepool cache: entitlement and the reader's profile (feedPrepoolCache.ts). */
export const PREPOOL_NAMESPACE = "cm:prepool:";
/** The platform kill-switch overrides the route reads through the same adapter. */
export const FLAGS_NAMESPACE = "cm:flags:";

/** Every recorded call, of any kind, whose key is in this namespace. */
export function callsIn(calls: readonly string[], namespace: string): string[] {
  return calls.filter((c) => c.includes(namespace));
}

/** The writes whose key is in this namespace, as `set <key>` strings. */
export function setsIn(calls: readonly string[], namespace: string): string[] {
  return callsIn(calls, namespace).filter((c) => c.startsWith("set "));
}

/** The distinct keys written in this namespace, without the `set ` prefix. */
export function keysIn(calls: readonly string[], namespace: string): string[] {
  return Array.from(new Set(setsIn(calls, namespace).map((c) => c.slice(4))));
}
