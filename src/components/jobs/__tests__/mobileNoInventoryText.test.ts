import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// CM mobile item 22: no remaining/total inventory text at the bottom of the mobile list; counters and pagination stay.
const page = readFileSync("src/app/jobs/page.tsx", "utf8");

describe("mobile bottom inventory text (item 22)", () => {
  it("normal loading has no button or remaining count at any width", () => {
    // Desktop: the button shows for a load error or a paused auto-load, and as the safety net when the chain is
    // simply idle and more rows can load - never while a request is in flight. Phone is unchanged.
    // `tailWaitExpired` is the third of those reasons, not a fourth kind: a tail request that has waited past its
    // window is the same "nothing is happening, here is something to press" case as a pause, which is why the feed
    // can never sit with rows left and no control.
    // The behavior of each case is asserted by rendering in feedStallWatchdog.test.tsx and
    // feedCannotStopGrowing.test.tsx.
    expect(page).toContain(
      "{(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || tailWaitExpired || (!loadingMore && !loadingJobs && canLoadMore))) && ("
    );
    expect(page).not.toContain("remaining)`");
    expect(page).not.toContain("`Load More Verified Positions (~");
  });

  it("tab counters and pagination state are untouched", () => {
    expect(page).toContain("count: savedCount,");
    expect(page).toContain("count: appliedCount,");
    // `canLoadMore` still gates on the active tab; what it asks changed from the server's flag alone to `tailCanAsk`,
    // because the ask has to survive while a good cursor is held even when the server has said there is no next page.
    expect(page).toContain("const canLoadMore = activeTab === \"recommended\" && tailCanAsk;");
    // Pinned in full so the composite is guarded rather than half of it: the server's flag is still the first term,
    // and the cursor fallback is bounded by `tailEndProven` so a proven end really does end the list.
    expect(page).toContain(
      "const tailCanAsk = Boolean(hasNextPage) || (!tailEndProven && Boolean(lastGoodCursorRef.current));"
    );
  });
});
