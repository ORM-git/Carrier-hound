/**
 * Why a feed request failed, named the way a surface can say it.
 *
 * A 503 from the feed route is not one failure. The route answers 503 when a read it needs for the reader's own
 * filters could not be completed - the company constraints (`recommended/route.ts:505`) and the experience-years
 * range (`:510`) - and the page told the reader every one of them was "a temporary issue querying the jobs
 * directory": a claim about the data for a failure in a preference read. The route already names the read in its
 * own error string; this carries that name through to the surface that says it, so the sentence names the read
 * that failed instead of the jobs directory.
 *
 * A rate limit is the other failure that used to land in the same branch: the route answers 429 with `Retry-After`,
 * and the reader's own burst was painted as our outage. It is its own reason, and its sentence says how long the
 * wait is rather than asking the reader to guess.
 *
 * A reason is only ever something a source actually said - the route's name for a read, or a status the route
 * answered. An unnamed failure keeps the generic copy: naming a cause we were not given is worse than saying
 * nothing specific.
 */
export type FeedFailureReason = "company-preferences" | "experience-years" | "rate-limited" | "job-function-filter" | "search-deadline";

/**
 * The one degraded answer whose card cannot be honest with a Retry (17 Dec).
 *
 * `pool-timeout-empty` means the feed's pool ran out of budget and every fallback under it composed to zero rows, so
 * the request was answered 503 with nothing. The card used to say "a temporary issue querying the jobs directory" and
 * offer Retry: there was no fault in that sense, and the retry spends the same budget on the same filters and fails
 * the same way. Measured live 17 Dec on build 0c0f80fb9524: /jobs?location=San Francisco&country=US with a saved
 * full-time preference answered 503 pool-timeout-empty, while the same filter with no job type answered 25 rows.
 */
/** The pair refusal: the card keeps Retry and drops the country advice, because neither can fix a deterministic answer. */
export const isJobFunctionFilterConflict = (reason: string | null | undefined): boolean =>
  reason === "job-function-filter";

export const isPoolTimeoutEmpty = (reason: string | null | undefined): boolean => reason === "pool-timeout-empty";

/**
 * A request the route refused as malformed: a 400 the page itself built (29 Dec 2026).
 *
 * The service answers a 400 once, without a retry, because the same request cannot succeed (see
 * feedCallerErrorOneRequest). The card used to offer a Retry anyway and say "a temporary issue querying the jobs
 * directory" - a claim about our data for a request that will fail identically every time it is sent. A retry that
 * cannot work is a worse lie than the refusal, so this reason draws the card without one.
 */
export const isBadRequest = (reason: string | null | undefined): boolean => reason === "bad-request";

/** What that card says instead: the truth about the wait, and the one control that can change the answer. */
export const POOL_TIMEOUT_EMPTY_SENTENCE =
  "This filter set is taking too long to search. Clearing a filter will make it faster.";

/**
 * The deadline fallback's name for the same class of answer, and the one that is NOT a dead end (24 Dec 2026).
 *
 * The route answers 503 `degraded: "deadline-empty"` when the read hit its deadline with nothing to serve
 * (deadlineFallback.ts:587, :770). Measured live on a Pro session the same evening: 503 with 0 rows at 10,067ms, and
 * the identical request 25 seconds later answered 200 with 25 rows at 3,539ms. So unlike `pool-timeout-empty` a Retry
 * is worth offering here - it clears by itself - but the sentence has to name the wait, because "a temporary issue
 * querying the jobs directory" is a claim about the data and this is a claim about time.
 */
export const isDeadlineEmpty = (reason: string | null | undefined): boolean => reason === "deadline-empty";

/**
 * The same wait, named for what actually happened (27 Dec 2026).
 *
 * `deadline-empty` was the answer for two different facts: the deadline answer's read came back with nothing, and the
 * deadline answer's read never came back at all. The second one is not a statement about the data, so it gets its own
 * name - and the same advice, because the reader's next move is the same: wait, or make the search cheaper. A reader
 * who is told the first when it was the second has been told the city has no jobs by an agent that never looked.
 */
export const isDeadlineReadTimeout = (reason: string | null | undefined): boolean =>
  reason === "deadline-read-timeout";

/** What that card says: the wait it was, and the control that makes the next attempt cheaper. */
export const DEADLINE_EMPTY_SENTENCE =
  "This filter set is taking too long to search right now. Try again, or clear a filter to make it faster.";

export const SEARCH_DEADLINE_REASON = "deadline-search-unavailable";
export const SEARCH_DEADLINE_SENTENCE = "This search took too long to return matching jobs. Try again.";

/** The route's error string, mapped to the read it names. Null when the route did not name one. */
export function feedFailureReasonFromServerError(error: unknown): FeedFailureReason | null {
  if (typeof error !== "string") return null;
  const name = error.trim().toLowerCase();
  if (name === "company preferences unavailable") return "company-preferences";
  if (name === "experience-years preferences unavailable") return "experience-years";
  // The pair refusal, both routes' string (25 Dec 2026). It is not a read that failed: it is an answer the route
  // decided to give, which is why its sentence names the two filters and asks for one to be dropped.
  if (name === "job function filter is unavailable") return "job-function-filter";
  return null;
}

/** The reader's name for the read a failure blocked. Null for a failure that is not a read. */
export function feedFailureReadLabel(reason: FeedFailureReason): string | null {
  if (reason === "company-preferences") return "your saved company filter";
  if (reason === "experience-years") return "your experience filter";
  if (reason === "job-function-filter") return "your job function filter and your industry filter";
  return null;
}

const waitClause = (seconds: number | null | undefined): string =>
  typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
    ? `Try again in ${Math.ceil(seconds)} second${Math.ceil(seconds) === 1 ? "" : "s"}.`
    : "Try again shortly.";

/**
 * The sentence for a named failure. "card" is the block that stands where the list would have been (nothing was
 * drawn); "continuation" is the line under the cards that are still on screen, so it has to say the list itself
 * is intact and only the next page did not arrive.
 */
export function feedFailureSentence(
  reason: FeedFailureReason | null | undefined,
  context: "card" | "continuation",
  options: { retryInSeconds?: number | null } = {}
): string | null {
  if (!reason) return null;
  if (reason === "rate-limited") {
    return context === "continuation"
      ? `You've loaded a lot of pages in a short time, so the next page did not load. ${waitClause(options.retryInSeconds)}`
      : `You've loaded a lot of pages in a short time, so the feed is paused for a moment. ${waitClause(options.retryInSeconds)}`;
  }
  if (reason === "search-deadline") {
    return context === "continuation"
      ? "This search took too long to load the next page. Try again."
      : SEARCH_DEADLINE_SENTENCE;
  }
  if (reason === "job-function-filter") {
    // The one failure the reader can fix themselves, and only by undoing one of their own two picks. Measured live on
    // build b9214b2b, 25 Dec, Pro session: the card said "a temporary issue querying the jobs directory" and advised
    // changing the country filter, while the sidebar showed the industry and the pill that actually conflicted. So this
    // sentence names both halves and says what to do; the generic advice line is suppressed for this reason in the page.
    return context === "continuation"
      ? "Your job function pick and your industry filter can't be used together yet, so the next page did not load. Drop one of them and try again."
      : "Your job function pick and your industry filter can't be used together yet. Drop one of them to load the feed.";
  }
  const read = feedFailureReadLabel(reason);
  return context === "continuation"
    ? `We couldn't read ${read}, so the next page did not load. Try again.`
    : `We couldn't read ${read}, so this list could not be built.`;
}
