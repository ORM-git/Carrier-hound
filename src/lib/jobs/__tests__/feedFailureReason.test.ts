import { describe, expect, it } from "vitest";
import {
  feedFailureReasonFromServerError,
  feedFailureSentence,
  isJobFunctionFilterConflict,
  isPoolTimeoutEmpty,
  POOL_TIMEOUT_EMPTY_SENTENCE,
} from "@/lib/jobs/feedFailureReason";

/**
 * The route names the read it could not complete, and the page says that name instead of "the jobs directory".
 * These are the route's own two strings (`recommended/route.ts:505` and `:510`); anything else must stay unnamed,
 * because a guess about the cause is worse than the generic sentence.
 */
describe("the route's own name for a failed read", () => {
  it("maps the company-preferences answer", () => {
    expect(feedFailureReasonFromServerError("Company preferences unavailable")).toBe("company-preferences");
  });

  it("maps the experience-years answer", () => {
    expect(feedFailureReasonFromServerError("Experience-years preferences unavailable")).toBe("experience-years");
  });

  it("maps the pair refusal both routes now send", () => {
    // 25 Dec 2026: the feed's string and the search route's string are the same sentence, so one mapping covers both.
    expect(feedFailureReasonFromServerError("Job function filter is unavailable")).toBe("job-function-filter");
  });

  it("leaves a name it does not know unnamed", () => {
    expect(feedFailureReasonFromServerError("Filters unavailable")).toBeNull();
    expect(feedFailureReasonFromServerError("Invalid industries")).toBeNull();
    expect(feedFailureReasonFromServerError("Rate limit exceeded. Please try again shortly.")).toBeNull();
    expect(feedFailureReasonFromServerError(undefined)).toBeNull();
    expect(feedFailureReasonFromServerError(null)).toBeNull();
    expect(feedFailureReasonFromServerError({ error: "Company preferences unavailable" })).toBeNull();
  });
});

describe("the sentence a named failure says", () => {
  it("names both filters for the pair refusal and says to drop one", () => {
    const card = feedFailureSentence("job-function-filter", "card") || "";
    expect(card).toContain("job function");
    expect(card).toContain("industry filter");
    expect(card).toContain("Drop one");
    expect(card).not.toContain("jobs directory");
    const tail = feedFailureSentence("job-function-filter", "continuation") || "";
    expect(tail).toContain("Drop one");
    expect(tail).toContain("next page did not load");
    // The card's advice line is suppressed for this reason, and the predicate that does it must agree with the reason.
    expect(isJobFunctionFilterConflict("job-function-filter")).toBe(true);
    expect(isJobFunctionFilterConflict("company-preferences")).toBe(false);
    expect(isJobFunctionFilterConflict(null)).toBe(false);
  });

  it("names the read on the card and does not blame the jobs directory", () => {
    const sentence = feedFailureSentence("company-preferences", "card");
    expect(sentence).toContain("saved company filter");
    expect(sentence).not.toContain("jobs directory");
  });

  it("says the list is intact when only the next page failed", () => {
    const sentence = feedFailureSentence("experience-years", "continuation");
    expect(sentence).toContain("experience filter");
    expect(sentence).toContain("next page did not load");
    expect(sentence).toContain("Try again");
  });

  it("recognises the pool timeout with nothing to serve, and only that reason", () => {
    // 17 Dec: this is the answer whose card must not offer a Retry.
    expect(isPoolTimeoutEmpty("pool-timeout-empty")).toBe(true);
    for (const other of ["pool-timeout-fallback", "deadline-fallback", "query-timeout", null, undefined, ""]) {
      expect(isPoolTimeoutEmpty(other)).toBe(false);
    }
  });

  it("says the filter set is taking too long, and offers no retry in the sentence", () => {
    expect(POOL_TIMEOUT_EMPTY_SENTENCE).toContain("taking too long to search");
    expect(POOL_TIMEOUT_EMPTY_SENTENCE).not.toMatch(/temporary issue|try again|jobs directory/i);
  });

  it("says nothing specific when there is no name", () => {
    expect(feedFailureSentence(null, "card")).toBeNull();
    expect(feedFailureSentence(undefined, "continuation")).toBeNull();
  });
});
