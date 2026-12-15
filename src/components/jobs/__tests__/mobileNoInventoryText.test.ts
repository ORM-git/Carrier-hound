import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// CM mobile item 22: no remaining/total inventory text at the bottom of the mobile list; counters and pagination stay.
const page = readFileSync("src/app/jobs/page.tsx", "utf8");

describe("mobile bottom inventory text (item 22)", () => {
  it("normal loading has no button or remaining count at any width", () => {
    // Desktop: the button shows for a load error or a paused auto-load, and as the safety net when the chain is
    // simply idle and more rows can load - never while a request is in flight. Phone is unchanged.
    // The behavior of each case is asserted by rendering in feedStallWatchdog.test.tsx and
    // feedCannotStopGrowing.test.tsx.
    expect(page).toContain(
      "{(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || (!loadingMore && !loadingJobs && canLoadMore))) && ("
    );
    expect(page).not.toContain("remaining)`");
    expect(page).not.toContain("`Load More Verified Positions (~");
  });

  it("tab counters and pagination state are untouched", () => {
    expect(page).toContain("count: savedCount,");
    expect(page).toContain("count: appliedCount,");
    expect(page).toContain("const canLoadMore = activeTab === \"recommended\" && hasNextPage;");
  });
});
