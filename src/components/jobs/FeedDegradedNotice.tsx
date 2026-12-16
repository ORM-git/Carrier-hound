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
  onRetry,
}: {
  reason?: string | null;
  onRetry?: () => void;
}) {
  if (reason === "deadline-fallback") {
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-deadline">
          This list could not be ranked in time, so it shows recent jobs instead.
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
  return (
    <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="feed-degraded-wider">
      Search is slow right now, so this list is wider than your filters.
    </div>
  );
}
