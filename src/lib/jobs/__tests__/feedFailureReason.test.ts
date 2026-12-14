import { describe, expect, it } from "vitest";
import {
  feedFailureReasonFromServerError,
  feedFailureSentence,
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

  it("says nothing specific when there is no name", () => {
    expect(feedFailureSentence(null, "card")).toBeNull();
    expect(feedFailureSentence(undefined, "continuation")).toBeNull();
  });
});
