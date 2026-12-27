import { describe, expect, it } from "vitest";
import { nextRefillTarget, PREFETCH_PAGES } from "../pagination";

// Owner, 13 Dec: the feed would not scroll. `reached` counts rendered cards, `loaded` counts fetched pages, and on a
// degraded answer most fetched rows never render - so the loader sits PREFETCH_PAGES ahead of what rendered and the
// plain lookahead returns null, which used to stop both automatic paths for good.
const CEILING = 6;
const base = { loaded: 5, reached: 2, hasNextPage: true, gesturePages: 0, cardlessPages: 2, ceiling: CEILING, gestureEscapeAllowed: true };

describe("nextRefillTarget", () => {
  it("deadlock state: five pages loaded, two rendered, still yields one more page", () => {
    expect(nextRefillTarget(base)).toBe(base.loaded + 1);
    // Revert-first: restore the plain `refillTarget` call and this is null.
  });

  it("keeps the normal lookahead whenever the loader is not ahead", () => {
    expect(nextRefillTarget({ ...base, loaded: 3, reached: 3 })).toBe(3 + PREFETCH_PAGES);
  });

  it("stops at the per-gesture ceiling", () => {
    expect(nextRefillTarget({ ...base, gesturePages: CEILING })).toBeNull();
  });

  // Owner, 16 Dec, via main: the cardless gate is the AUTOMATIC path's rule, not the reader's. A gesture spends its
  // page whether the pages have been rendering cards or not - the feed that renders half of what it fetches is exactly
  // the one where that counter never reached two (measured: 205 ids fetched, 106 cards rendered).
  it("a reader's gesture spends its page whatever the pages rendered, and still stops at the ceiling", () => {
    expect(nextRefillTarget({ ...base, cardlessPages: 0 })).toBe(base.loaded + 1);
    expect(nextRefillTarget({ ...base, cardlessPages: 1 })).toBe(base.loaded + 1);
    expect(nextRefillTarget({ ...base, cardlessPages: 0, gesturePages: CEILING })).toBeNull();
  });

  it("the automatic path keeps the yield rule: two decisions with no new card, and never past the ceiling", () => {
    expect(nextRefillTarget({ ...base, gestureEscapeAllowed: false, cardlessPages: 1 })).toBeNull();
    expect(nextRefillTarget({ ...base, gestureEscapeAllowed: false, cardlessPages: 2 })).toBe(base.loaded + 1);
    expect(nextRefillTarget({ ...base, gestureEscapeAllowed: false, cardlessPages: 2, gesturePages: CEILING })).toBeNull();
  });

  it("the loader's own warm-up does not escape while the pages are rendering cards", () => {
    // The bounded look-ahead keeps its exact numbers while nobody is touching the page AND cards are arriving: the
    // automatic escape needs two decisions in a row that rendered nothing (owner, 16 Dec, via main - the gate belongs
    // to that path, and the call site now passes `false` for it instead of the literal `true` it used to).
    expect(nextRefillTarget({ ...base, gestureEscapeAllowed: false, cardlessPages: 0 })).toBeNull();
    expect(nextRefillTarget({ ...base, gestureEscapeAllowed: false, cardlessPages: 1 })).toBeNull();
  });

  it("never asks for a page when the server says there is no next page", () => {
    expect(nextRefillTarget({ ...base, hasNextPage: false })).toBeNull();
  });
});
