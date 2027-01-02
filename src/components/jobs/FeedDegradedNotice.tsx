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
/**
 * The line a RELAXED page owes the reader, above the reason line and independent of it.
 *
 * The route has always said which filters it gave up (`relaxed: { rungs, labels }`) and the client never read it, so the
 * bar kept showing filters the page had not applied. Owner, 14 Dec: "never mix silently" - so the labels are named, all
 * of them, and the sentence says why before it says what.
 *
 * Wording is main's, verbatim (29 Dec 2026), and it is one sentence for any number of labels: the colon keeps it from
 * needing "filter" or "filters" in code.
 */
export function relaxedLabelsLine(labels: readonly string[]): string {
  return `To show you more results, this list also includes jobs that do not match these filters: ${labels.join(", ")}. Your other filters still apply.`;
}

function ReasonLine({
  reason,
  windowDays,
  onRetry,
  needsResume = false,
  resumeUnknown = false,
  scored = false,
  servedCount,
  pageSize,
  recencyOrder = false,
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
   * The rows this answer actually served, and how many a full page holds.
   *
   * Owner report, 26 Dec, from a screenshot of his own feed: one card under a line claiming the list was "wider
   * than your filters". The claim was false in the only way that mattered to him - the list was NARROWER than the
   * request. Measured live the same night on a cold Pro session: three cards under that sentence while the very
   * same request, made from the same page a second later, answered 25 rows. A wider SET and a shorter LIST are
   * both true of the fallback, and the reader is looking at the list, so a short fallback page says it stopped
   * short instead of claiming breadth it does not show.
   */
  servedCount?: number;
  pageSize?: number;
  /**
   * The answer says it was served in recency order while the reader asked for matches (main, 29 Dec 2026).
   *
   * The route has published this fact all along (`order`), and the page never read it: the notice was raised by a
   * degraded REASON, so an answer that was fine and simply chosen a different order printed its scores under no line
   * at all. This is that case, and it borrows the sentence the deadline branch already uses for the same fact - the
   * reader is looking at the newest jobs rather than their ranked matches - rather than adding new copy.
   */
  recencyOrder?: boolean;
  /** The filters this page gave up, named by the server. Rendered as the line above whatever reason line applies. */
  relaxedLabels?: string[];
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
  // The timeout family (29 Dec 2026, the degraded-with-rows row). These reasons reach this component now that the
  // service raises the notice for them, and they are the same fact to a reader as a spent budget: the search stopped at
  // what it had found. Without them they would fall through to the default sentence and claim the list is WIDER than the
  // reader's filters, which is the opposite of a list that stopped short.
  const stoppedShort =
    reason === "budget" ||
    reason === "ladder" ||
    reason === "deadline" ||
    reason === "query-timeout" ||
    reason === "continuation-timeout" ||
    reason === "handler-deadline" ||
    reason === "wrapper-deadline" ||
    reason === "deadline-read-timeout" ||
    reason === "rung-unavailable";
  if (stoppedShort) {
    // The search route's own cuts (24 Dec): the reader's filters are intact and the list stopped early, so the honest
    // sentence is about the page, not about a wider list. "Wider than your filters" is false here and was the only
    // sentence a partial page could have reached before this branch existed. Three reasons, two sentences: a handler
    // deadline and a spent scan budget are the same fact to a reader - it stopped at what it had found.
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-partial">
          {reason === "ladder"
            ? "This list stopped early, so there may be more jobs than it shows."
            : "Search is slow right now, so this list stopped at the jobs found so far."}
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
  if (recencyOrder) {
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-recency">
          This list shows the newest jobs rather than your ranked matches.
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
  if (reason === "pool-timeout") {
    // Main, 20 Dec: the plain pool is not the cheap corpus-wide fallback. It carries the reader's own filters (route.ts:
    // "the same plain query as before, carrying the unchanged user filters"), so the one thing the read does not carry is the
    // ranking - and "wider than your filters" would be a false statement about a list that kept them.
    // Owner, 27 Dec (row 270): the route ranks this page now, so the sentence that said it was not ranked is gone.
    // 29 Dec: and that left the branch with NO sentence at all - a window and a Try again over a list that never said
    // what had happened to it. Main's wording, verbatim, and the lane's with one noun changed: "match order" is our
    // word, "match score" is the number the card itself shows, so the sentence points at something the reader can see.
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-pool">
          This list came from a wider pool, so it is not sorted by your match score.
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
  // A fallback that served less than a page is a short list, whatever its pool was. See servedCount above.
  // Row 387: a tail that did not answer is the same fact to a reader as a page that came up short - the list stopped
  // before the jobs it should show - and it is the one reason that reaches this component with no rows of its own.
  // So it takes the existing sentence rather than falling through to "wider than your filters", which would be false
  // about a list that is shorter than the reader's filters asked for.
  const shortFallback =
    reason === "tail-unavailable" ||
    (typeof servedCount === "number" && typeof pageSize === "number" && servedCount > 0 && servedCount < pageSize);
  if (shortFallback) {
    return (
      <div className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2" data-testid="feed-degraded-wider">
        <span data-testid="feed-degraded-short">
          Search is slow right now, so this list stopped short of the jobs it should show.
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
      {/* "Wider than your filters" is true of the pool fallbacks and false of a windowed search page, which kept every
          filter and narrowed the time range instead. With a reason, both are true: a wider pool AND a shorter window. */}
      {(!days || Boolean(reason)) && (
        <span>Search is slow right now, so this list is wider than your filters.</span>
      )}
      {windowSpan}
    </div>
  );
}

/**
 * The line above the list: the filters this page gave up, then whatever reason line applies to the answer.
 *
 * Two lines and not one, because they are different facts: a page can be both relaxed and a fallback, and a reader told
 * only about the fallback still would not know which of their own filters the list stopped applying.
 */
export default function FeedDegradedNotice(props: React.ComponentProps<typeof ReasonLine>) {
  const named = (props.relaxedLabels ?? []).filter((label) => typeof label === "string" && label.trim().length > 0);
  // A healthy answer that only gave up filters has no reason, no window and no other order to explain. The default line
  // below says "Search is slow right now", which nothing on such a page measured, so the named filters stand alone.
  const hasReason = Boolean(props.reason) || Boolean(props.recencyOrder) || (props.windowDays ?? 0) > 0;
  return (
    <>
      {named.length > 0 && (
        <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="feed-relaxed">
          <span>{relaxedLabelsLine(named)}</span>
        </div>
      )}
      {(hasReason || named.length === 0) && <ReasonLine {...props} />}
    </>
  );
}
