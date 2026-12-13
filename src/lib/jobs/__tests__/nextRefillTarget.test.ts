import { describe, expect, it } from "vitest";
import { nextRefillTarget, PREFETCH_PAGES } from "../pagination";

// Owner, 13 Dec: the feed would not scroll. `reached` counts rendered cards, `loaded` counts fetched pages, and on a
// degraded answer most fetched rows never render - so the loader sits PREFETCH_PAGES ahead of what rendered and the
// plain lookahead returns null, which used to stop both automatic paths for good.
const CEILING = 6;
const base = { loaded: 5, reached: 2, hasNextPage: true, gesturePages: 0, cardlessPages: 0, ceiling: CEILING, readerScrolled: true };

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

  it("stops once two consecutive pages have added nothing", () => {
    expect(nextRefillTarget({ ...base, cardlessPages: 2 })).toBeNull();
    expect(nextRefillTarget({ ...base, cardlessPages: 1 })).toBe(base.loaded + 1);
  });

  it("does not escape on the loader's own warm-up, only when the reader is driving", () => {
    // The bounded look-ahead keeps its exact numbers while nobody is touching the page.
    expect(nextRefillTarget({ ...base, readerScrolled: false })).toBeNull();
  });

  it("never asks for a page when the server says there is no next page", () => {
    expect(nextRefillTarget({ ...base, hasNextPage: false })).toBeNull();
  });
});
