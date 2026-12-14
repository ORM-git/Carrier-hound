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
 * A reason is only ever the route's own name for a read. An unnamed failure keeps the generic copy: naming a
 * cause we were not given is worse than saying nothing specific.
 */
export type FeedFailureReason = "company-preferences" | "experience-years";

/** The route's error string, mapped to the read it names. Null when the route did not name one. */
export function feedFailureReasonFromServerError(error: unknown): FeedFailureReason | null {
  if (typeof error !== "string") return null;
  const name = error.trim().toLowerCase();
  if (name === "company preferences unavailable") return "company-preferences";
  if (name === "experience-years preferences unavailable") return "experience-years";
  return null;
}

/** The reader's name for the read, used inside a sentence. */
export function feedFailureReadLabel(reason: FeedFailureReason): string {
  return reason === "company-preferences" ? "your saved company filter" : "your experience filter";
}

/**
 * The sentence for a named failure. "card" is the block that stands where the list would have been (nothing was
 * drawn); "continuation" is the line under the cards that are still on screen, so it has to say the list itself
 * is intact and only the next page did not arrive.
 */
export function feedFailureSentence(
  reason: FeedFailureReason | null | undefined,
  context: "card" | "continuation"
): string | null {
  if (!reason) return null;
  const read = feedFailureReadLabel(reason);
  return context === "continuation"
    ? `We couldn't read ${read}, so the next page did not load. Try again.`
    : `We couldn't read ${read}, so this list could not be built.`;
}
