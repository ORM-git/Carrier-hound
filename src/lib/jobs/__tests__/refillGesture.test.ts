import { describe, expect, it } from "vitest";
import { nextRefillTarget, refillTarget, PREFETCH_PAGES } from "@/lib/jobs/pagination";

/**
 * Owner, 16 Dec, via main: "a feed cannot stop growing while hasNextPage is true" - stated precisely, because the
 * loose form is not true and should not be pinned: a feed SHOULD stop growing when the reader is not asking, which is
 * what the lookahead bound is for. The invariant worth pinning is that a reader who IS asking always gets a request
 * while the server says there is more.
 *
 * The defect this fails on (three walks, 205 ids fetched against 106 cards rendered on a Mumbai filter):
 * `reached` advances only from the card IntersectionObserver, so it counts cards that have actually scrolled into
 * view. A feed that renders SOME rows per page - about half, in that walk - leaves `loaded - reached` past the bound
 * of PREFETCH_PAGES, `refillTarget` returns null, and the rescue is gated on `cardlessPages >= 2`, which a feed that
 * renders anything never reaches. So neither the sentinel nor a real gesture can release the feed, and the only way
 * on is the Load More button, which bypasses this function entirely.
 */
describe("a reader who is asking always gets a request while the server has more", () => {
  it("a gesture at a 4-page gap is not refused because the pages rendered some cards", () => {
    const loaded = 8;   // pages fetched
    const reached = 4;  // pages the reader has actually read
    expect(loaded - reached).toBeGreaterThanOrEqual(PREFETCH_PAGES);
    // The reader asked: a wheel/key/touch, which is what `gestureEscapeAllowed` means at the call site.
    const target = nextRefillTarget({
      loaded,
      reached,
      hasNextPage: true,
      gesturePages: 0,
      // Every page rendered a handful of cards, so the "two decisions with nothing rendered" counter keeps resetting.
      cardlessPages: 0,
      ceiling: 6,
      gestureEscapeAllowed: true,
    });
    expect(target).not.toBeNull();
    expect(target).toBe(loaded + 1);
  });

  it("and the automatic path is still bounded, so this does not become an unbounded prefetch", () => {
    const loaded = 8;
    const reached = 4;
    // No gesture: the sentinel alone must not spend more than the bound, or a stationary reader would be prefetched.
    expect(nextRefillTarget({
      loaded, reached, hasNextPage: true, gesturePages: 0, cardlessPages: 0, ceiling: 6, gestureEscapeAllowed: false,
    })).toBeNull();
    // And with nothing left to fetch, nothing is asked for whatever the reader does.
    expect(nextRefillTarget({
      loaded, reached, hasNextPage: false, gesturePages: 0, cardlessPages: 5, ceiling: 6, gestureEscapeAllowed: true,
    })).toBeNull();
    // The per-run ceiling still holds: a gesture cannot pull the whole feed.
    expect(nextRefillTarget({
      loaded, reached, hasNextPage: true, gesturePages: 6, cardlessPages: 5, ceiling: 6, gestureEscapeAllowed: true,
    })).toBeNull();
    // A healthy feed keeps the plain bound and never reaches the escape at all.
    expect(refillTarget(4, 4)).toBe(7);
  });
});
