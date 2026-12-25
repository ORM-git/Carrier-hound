/**
 * The sentence above a degraded list, as a value rather than as JSX (25 Dec 2026).
 *
 * Why this lives here: the notice component branches on the reason the server named, and one reason - 
 * `pool-timeout-fallback` - was in the route's allow-list (`service.ts` NOTICE_DEGRADED_REASONS) and had no branch, so
 * it fell to the catch-all and told the reader "Search is slow right now, so this list is wider than your filters".
 * That sentence is false for that state: when the pool budget expires the route serves the cheap RECENT read
 * (`recommended/route.ts:2769`, `:2802`), which is the newest rows, not the reader's filters widened. It is the
 * sentence a reader sees during a slow window, which is exactly when they are most likely to be confused.
 *
 * A component cannot be proved from a sandbox that has no React, so the sentence is a plain function here and the
 * component reads it. The catch-all stays the catch-all: an unknown reason returns null, and the component's own
 * default sentence is unchanged.
 */

/** Reasons the notice has a sentence of its own for. */
export type DegradedNoticeReason =
  | "deadline-fallback"
  | "pool-timeout"
  | "pool-timeout-fallback";

/**
 * The sentence for a reason, or null when this reason has none of its own (the caller keeps its catch-all).
 *
 * `pool-timeout-fallback` is deliberately NOT the deadline sentence: both serve recent rows, but the deadline page is
 * the newest rows corpus-wide with no pool involved, and saying "ran out of time" for a page that never started a pool
 * would be the same kind of near-miss this file exists to remove. It is not the pool-timeout sentence either - that
 * one keeps the reader's filters and only loses the ranking.
 */
export function degradedNoticeSentence(reason: string | null | undefined): string | null {
  switch (reason) {
    case "pool-timeout-fallback":
      return "The full search ran out of time, so this list shows recent jobs rather than your matches.";
    default:
      return null;
  }
}

/**
 * The line at the load-more control when a continuation ran out of time but still returned rows (25 Dec 2026).
 *
 * Not the notice above the list: that is a page-level statement about the list itself, and `service.ts` excludes
 * `continuation-timeout` from it for exactly that reason. Not the pool sentence either - the reader's list is not
 * showing recent jobs, it is showing their own list minus the next page. The control stays on screen because the route
 * answers `hasNextPage: true` on this path, so the reader can tap again; this line is what tells them why they had to.
 */
export function continuationTimeoutSentence(): string {
  return "We could not load more just now - the search ran out of time. Try again.";
}
