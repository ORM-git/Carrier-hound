/**
 * Row 504: the onboarding resume read had no bound, so a dependency that stopped answering left the promise pending
 * and a caller that waits for it never rendered the upload prompt. A reader who genuinely has no resume saw nothing
 * until they reloaded, and nothing on the page said it was wrong.
 *
 * The two halves are separate on purpose. A bound alone turns a hang into "you have no resume", which is the wrong
 * sentence and the failure row 409 exists for; so the cell asserts both the bound AND that the caller is told the read
 * did not finish.
 */
import { describe, expect, it, vi } from "vitest";
import { fetchOnboardingResumePresence, PRESENCE_READ_BUDGET_MS } from "@/lib/resume/presence";
import { NO_ONBOARDING_RESUME } from "@/lib/resume/presenceRules";

/** A client whose two doors never answer, and whose session read does. */
function hangingClient() {
  const never = () => new Promise<never>(() => {});
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: never }) }) }),
  };
}

/** A client that answers both doors, with nothing stored: the reader really has no resume. */
function answeringClient(row: any) {
  return {
    auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }),
  };
}

describe("the resume read is bounded, and says when it did not finish", () => {
  it("a read that never answers resolves inside the budget and tells the caller it did not finish", async () => {
    vi.useFakeTimers();
    try {
      const readFailed = vi.fn();
      const pending = fetchOnboardingResumePresence("u-1", hangingClient(), readFailed);
      // Nothing has answered yet, so the promise is still pending and the caller has not been told anything.
      await Promise.resolve();
      expect(readFailed).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(PRESENCE_READ_BUDGET_MS + 1);
      const settled = await Promise.race([pending, Promise.resolve("still-pending" as const)]);
      expect(settled, "a hung read left the caller waiting past the budget").not.toBe("still-pending");
      expect(settled).toEqual(NO_ONBOARDING_RESUME);
      // The bound is only half of it: the caller has to be able to say "we could not read it" rather than "you have
      // none", or the reader gets the wrong sentence.
      expect(readFailed, "the caller was never told the read did not finish").toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a read that answers still answers with its own value, and is not treated as a failure", async () => {
    const readFailed = vi.fn();
    const presence = await fetchOnboardingResumePresence("u-1", answeringClient(null), readFailed);
    expect(presence).toEqual(NO_ONBOARDING_RESUME);
    expect(readFailed, "an answered read with nothing stored is not a failed read").not.toHaveBeenCalled();
  });
});
