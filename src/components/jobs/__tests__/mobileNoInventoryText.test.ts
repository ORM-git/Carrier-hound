import { readFileSync } from "fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar, { type TopBarTab } from "@/components/shell/AppTopBar";
import { trackerTabCount } from "@/lib/tracker/degradedTracker";

// CM mobile item 22: no remaining/total inventory text at the bottom of the mobile list; counters and pagination stay.
const page = readFileSync("src/app/jobs/page.tsx", "utf8");

describe("mobile bottom inventory text (item 22)", () => {
  it("normal loading has no button or remaining count at any width", () => {
    // Desktop: the button shows only for an error, a paused auto-load, or the row 44 cap (hiddenFetchCapped: after
    // 3 automatic fetches that only found logo-hidden jobs, the user gets a manual Load More). Phone is unchanged.
    // The behavior of each case is asserted by rendering in jobsLogoHidePolicy.test.tsx.
    expect(page).toContain("{(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || hiddenFetchCapped)) && (");
    expect(page).not.toContain("remaining)`");
    expect(page).not.toContain("`Load More Verified Positions (~");
  });

  // The Saved and Applied counters come from the tracker read. When that read is degraded the count is the local
  // cache, not the user's applications, so the tab prints no number at all (not a 0 either). The page builds each
  // tab's count with trackerTabCount, so this renders the real top bar with exactly that value.
  const renderCounts = (degraded: boolean, saved: number, applied: number) => {
    const tab = (id: string, label: string, count: number): TopBarTab => ({
      id, label, count: trackerTabCount(degraded, count) ?? undefined, active: false, onClick: () => {},
    });
    const tabs = [tab("saved", "Saved", saved), tab("applied", "Applied", applied)];
    const html = renderToStaticMarkup(React.createElement(AppTopBar, { pageLabel: "JOBS", tabs, mobileTabs: tabs, onSearchChange: () => {} }));
    return html.slice(html.indexOf('data-testid="mobile-feed-tabs"'), html.indexOf("</nav>"));
  };

  it("a degraded tracker tab renders no number and no zero", () => {
    const nav = renderCounts(true, 7, 0);
    expect(nav).toContain("Saved");
    expect(nav).toContain("Applied");
    expect(nav).not.toMatch(/>\d+</); // not the cached 7, not a 0
  });

  it("a healthy tracker tab still shows its real count, zero included", () => {
    const nav = renderCounts(false, 7, 0);
    expect(nav).toContain(">7<");
    expect(nav).toContain(">0<");
  });

  it("the page gives both tracker tabs their count through trackerTabCount, never the raw count", () => {
    expect(page).toContain("count: trackerTabCount(trackerDegraded, savedCount) ?? undefined,");
    expect(page).toContain("count: trackerTabCount(trackerDegraded, appliedCount) ?? undefined,");
    expect(page).not.toContain("count: savedCount,");
    expect(page).not.toContain("count: appliedCount,");
  });

  it("pagination state is untouched", () => {
    expect(page).toContain("const canLoadMore = activeTab === \"recommended\" && hasNextPage;");
  });
});
