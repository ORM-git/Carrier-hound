import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// CM mobile item 13: no standalone circle-slash (Ban) button on mobile cards or the mobile detail sticky
// strip; hiding there stays available as the labeled "Remove From List" menu action. The mobile overview
// action row (in the header body, not the sticky strip) intentionally carries the block-icon Hide circle.
const card = readFileSync("src/components/jobs/JobCardContent.tsx", "utf8");
const detail = readFileSync("src/components/jobs/JobDetailView.tsx", "utf8");
const menu = readFileSync("src/components/jobs/JobCardMenu.tsx", "utf8");

const between = (src: string, start: string, end: string) => {
  const i = src.indexOf(start);
  expect(i).toBeGreaterThan(-1);
  const j = src.indexOf(end, i);
  expect(j).toBeGreaterThan(i);
  return src.slice(i, j);
};

describe("mobile hide control (item 13)", () => {
  it("mobile card footer actions have no standalone ban button", () => {
    const footer = between(card, "Footer divider, posted time on left", "function CircularMatchRing(");
    expect(footer).not.toContain("<Ban");
    expect(footer).not.toContain('aria-label="Hide position"');
  });

  // Owner, 26 Dec 2026: the Hidden Jobs concept is gone from the app, so neither the sticky strip nor the overview
  // action row carries a hide control any more - the strip keeps Share, the action row keeps Heart/Apply.
  it("mobile detail strip carries Share, not a ban button or a hide row", () => {
    const strip = between(detail, 'data-testid="mobile-sticky-header-strip"', "MATCH INSIGHTS & TRACKER PANEL");
    expect(strip).not.toContain("<Ban");
    expect(strip).not.toContain("onHide");
    expect(strip).not.toContain("onRemoveFromList");
    expect(strip).toContain('data-testid="mobile-header-share-button"');
  });

  it("the overview action row carries no block-icon Hide circle", () => {
    const actionRow = between(detail, "w-16 h-16 rounded-2xl", "{/* Mobile pills:");
    expect(actionRow).not.toContain("<Ban");
    expect(actionRow).not.toContain('aria-label="Hide position"');
    expect(actionRow).not.toContain("onHide");
  });

  it("the card menu no longer carries the hide row", () => {
    // Owner, 26 Dec 2026: "Remove From List" was the mechanism that created a hidden job, so it went with the
    // Hidden Jobs view. Three rows remain: Already Applied, Share, Report Issue.
    expect(menu).not.toContain("Remove From List");
    expect(menu).not.toContain("onRemoveFromList");
  });
});
