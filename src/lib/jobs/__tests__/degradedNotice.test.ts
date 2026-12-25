import { describe, expect, it } from "vitest";
import { continuationTimeoutSentence, degradedNoticeSentence } from "@/lib/jobs/degradedNotice";

// 25 Dec 2026. `pool-timeout-fallback` was in the notice's allow-list (`service.ts` NOTICE_DEGRADED_REASONS, alongside
// deadline-fallback and pool-timeout) and had no branch in `FeedDegradedNotice.tsx`, so it fell to the catch-all and told
// the reader "Search is slow right now, so this list is wider than your filters". When the pool budget expires the route
// serves the cheap RECENT read (recommended/route.ts:2769, :2802) - the newest rows, not the reader's filters widened -
// so that sentence is false about the page the reader is looking at, during the slow window when they most need it true.
//
// The state cannot be constructed on demand (it fires only when the pool budget expires and the cheap read then returns
// rows), which is why it is proved here rather than by a live walk.

describe("the degraded notice's sentences (25 Dec 2026)", () => {
  it("names the pool-timeout fallback in words that are true of it", () => {
    const sentence = degradedNoticeSentence("pool-timeout-fallback");
    expect(sentence).toBe("The full search ran out of time, so this list shows recent jobs rather than your matches.");
    // The catch-all's claim, which is false for this state: the filters were not widened, they were not applied at all.
    expect(sentence).not.toMatch(/wider than your filters/i);
    // And it may not borrow the deadline fallback's story: no pool was involved on that page.
    expect(sentence).not.toMatch(/could not be ranked/i);
  });

  it("does not answer for a reason it has no sentence for, so the catch-all stays the catch-all", () => {
    // A missing branch turned into a default is how the wrong sentence arrives in the first place.
    expect(degradedNoticeSentence("some-unlisted-reason")).toBeNull();
    expect(degradedNoticeSentence(null)).toBeNull();
    expect(degradedNoticeSentence(undefined)).toBeNull();
    // The two reasons that already have their own branches in the component keep them.
    expect(degradedNoticeSentence("deadline-fallback")).toBeNull();
    expect(degradedNoticeSentence("pool-timeout")).toBeNull();
  });
});

describe("the continuation-timeout line at the load-more control (25 Dec 2026)", () => {
  it("says the search ran out of time, and does not claim the list is recent jobs or wider than the filters", () => {
    const sentence = continuationTimeoutSentence();
    expect(sentence).toBe("We could not load more just now - the search ran out of time. Try again.");
    // The reader's own list is on screen, minus the next page - so neither the pool sentence nor the catch-all applies.
    expect(sentence).not.toMatch(/recent jobs/i);
    expect(sentence).not.toMatch(/wider than your filters/i);
    // And it is a different sentence from the pool-timeout-fallback one, because it is a different fact.
    expect(sentence).not.toBe(degradedNoticeSentence("pool-timeout-fallback"));
  });
});
