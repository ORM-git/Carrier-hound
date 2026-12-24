"use client";

import React from "react";

/**
 * The one line above a degraded list, and what it is allowed to claim.
 *
 * Owner, 14 Dec: a fallback page that says the list "is wider than your filters" is telling the truth about one
 * fallback and the wrong story about the other. The pool-timeout fallback serves the reader's filters from a wider
 * pool. The deadline fallback never ranked anything: it serves recent jobs, and the reader deserves to be told that
 * instead of being left to wonder why the order is not theirs.
 *
 * Owner, 16 Dec: and it may not claim a field is missing unless it is. The deadline answer scores every row it serves,
 * and a Pro reader's rows on that page carry salary too (measured: "$50,000 - $70,000 /yr" on a Pro deadline page),
 * so "Scores and salary are missing on this page" was false about our own output. What is true for every reader of
 * that page is the first sentence only.
 */
export default function FeedDegradedNotice({
  reason,
  windowDays,
  onRetry,
  needsResume = false,
  resumeUnknown = false,
  scored = false,
  wider = false,
}: {
  reason?: string | null;
  /** The last N days of postings, when the server narrowed this page to a posted_at window. */
  windowDays?: number | null;
  onRetry?: () => void;
  /**
   * The reader has no scorable resume (none uploaded, or an upload whose parse did not land).
   * Owner walk, 19 Dec: on that page the ranking sentence and the cards contradicted each other -
   * "This list could not be ranked in time" above "Upload your resume to get the score". Nothing on
   * that page was rankable, so the ranking story is false for them; the card's sentence is the true
   * one, and this line says the same thing instead of the other story. Recovery stays either way.
   */
  needsResume?: boolean;
  /**
   * The resume read has not landed, so the page does not yet know whether this reader has a scorable resume.
   * Owner walk, 22 Dec: a reader with no resume at all was told the list "could not be ranked in time" - a claim
   * about the clock that nothing on the page measured. While the presence read is still in flight the ranking
   * story cannot be ruled out either, so the line takes the one sentence that is true whichever way it settles:
   * this is the newest set of jobs, not the reader's ranked list. The timeout sentence is kept for a reader we
   * know could have been ranked.
   */
  resumeUnknown?: boolean;
  /**
   * The rows on this page carry a score. Owner walk, 19 Dec: the deadline answer scores every row it serves, so
   * "could not be ranked in time" was false while the cards printed 68/68/56. The other half of the sentence is still
   * true and is the part the owner asked for on 14 Dec - the list is the newest rows corpus-wide, not the reader's
   * ranked list, and the reader deserves to be told why the order is not theirs. So the claim that failed goes, and
   * the disclosure stays.
   */
  scored?: boolean;
  /**
   * Whether the rows on this page really are wider than the reader's filters - the page's own signal, read from the
   * rows themselves (a fallback row carries no provenance). Live walk, 23 Dec, mobile: the notice said "this list is
   * wider than your filters" over 52 cards that all matched the Part-time filter the reader had applied. The claim is
   * now made only when the rows say so, not inferred from the reason that raised the notice.
   */
  wider?: boolean;
}) {
  // Owner, 16 Dec, via main: the route already computes this and the page threw it away. A windowed page is the
  // reader's own filters over a shorter time range, so it says the range, with the number, instead of leaving a list
  // that stops early unexplained. The deadline fallback never sets a window (it takes the newest rows corpus-wide and
  // carries no posted_at floor), so that page keeps its own sentence and no window claim.
  const days = typeof windowDays === "number" && windowDays > 0 ? windowDays : null;
  const windowSpan = days !== null ? (
    <span data-testid="feed-degraded-window">
      {`The full search took too long, so only jobs posted in the last ${days} ${days === 1 ? "day" : "days"} are shown.`}
    </span>
  ) : null;
  if (reason === "deadline-fallback") {
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-deadline">
          {needsResume
            ? "This list shows recent jobs instead, and the match score needs your resume."
            : scored || resumeUnknown
              ? "This list shows the newest jobs rather than your ranked matches."
              : "This list could not be ranked in time, so it shows recent jobs instead."}
        </span>
        {windowSpan}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="feed-degraded-retry"
            className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] font-bold"
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (reason === "scores-unavailable") {
    // A signed-in page whose rows carry no computed score at all. The list is the reader's own answer and the
    // rows are real; what is missing is the number, because the route could not read the answers it scores
    // against. Saying that is the difference between "we could not score this page" and a page of "Not scored
    // yet" tiles that reads as "you have nothing to match".
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-scores">
          These jobs came back without a match score. Try again to score them.
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="feed-degraded-retry"
            className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] font-bold"
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (reason === "preview-fallback") {
    // The search itself could not be answered, so this is the general list. It says that, in the same shape and the
    // same register as the deadline fallback above: what the reader is looking at, and why it is not their list.
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-preview">
          This list could not be loaded from your search, so it shows recent jobs instead.
        </span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="feed-degraded-retry"
            className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] font-bold"
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (reason === "pool-timeout-fallback") {
    // The reason `service.ts` lists and this component had no sentence for (walk, 23 Dec, mobile): it fell through to
    // the last branch and claimed a widened list. What this serve actually did is build the page from the cheap recent
    // read after the pool budget expired, so that is what it says. It makes no claim about the reader's filters either
    // way - the page's `wider` signal is what decides that, below.
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-pool-fallback">
          {wider
            ? "Search is slow right now, so this list is wider than your filters."
            : "The search took too long, so this list was built from the newest jobs."}
        </span>
        {windowSpan}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="feed-degraded-retry"
            className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] font-bold"
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  if (reason === "pool-timeout") {
    // Main, 20 Dec: the plain pool is not the cheap corpus-wide fallback. It carries the reader's own filters (route.ts:
    // "the same plain query as before, carrying the unchanged user filters"), so the one thing it does not carry is the
    // ranking - and "wider than your filters" would be a false statement about a list that kept them. Its own sentence,
    // same register as the others, and no card says it: the marking the 14 Dec decision relied on was removed on 15 Dec,
    // so this line is the reader's only notice that the order is not theirs.
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-pool">
          This list isn&apos;t ranked right now, so the order may look off.
        </span>
        {windowSpan}
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            data-testid="feed-degraded-retry"
            className="px-2.5 py-1 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] font-bold"
          >
            Try again
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
      {/* "Wider than your filters" is a claim about the rows, so it is made only when the page says the rows are wider.
          Every reason that raises this notice has its own sentence above; this branch is for a reason added later
          without one, and for a windowed page with no reason at all. Neither may borrow the widening claim. */}
      {wider ? (
        <span>Search is slow right now, so this list is wider than your filters.</span>
      ) : (
        <span data-testid="feed-degraded-generic">This list took longer than usual to build, so it may not be ranked the way it usually is.</span>
      )}
      {windowSpan}
    </div>
  );
}
