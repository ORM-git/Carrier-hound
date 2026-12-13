import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const card = fs.readFileSync(path.join(__dirname, "..", "JobCardContent.tsx"), "utf8");
const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");

describe("an unknown entitlement says so instead of offering to earn a score (owner, 12 Dec)", () => {
  it("the card has an explicit unavailable state on both surfaces", () => {
    expect(card).toContain('data-testid="card-score-unavailable"');
    expect(card).toContain('data-testid="mobile-card-score-unavailable"');
    expect(card).toContain("Score unavailable");
    expect(card).toContain("No score");
  });

  it("the unavailable state is checked before the add-a-resume CTA, so a Pro reader is not asked for a resume", () => {
    const desktop = card.indexOf(") : scoreUnavailable ? (");
    const mobile = card.indexOf(") : scoreUnavailable ? (", desktop + 1);
    expect(desktop).toBeGreaterThan(0);
    expect(mobile).toBeGreaterThan(desktop);
    expect(card.indexOf("+Score")).toBeGreaterThan(mobile);
  });

  it("it is one line, not a spinner", () => {
    const block = card.slice(card.indexOf('data-testid="card-score-unavailable"'), card.indexOf('data-testid="card-score-unavailable"') + 700);
    expect(block.toLowerCase()).not.toContain("animate-spin");
    expect(block.toLowerCase()).not.toContain("loading");
  });

  it("the page turns the server's unknown flag into that state, and only that flag", () => {
    expect(page).toContain("setEntitlementUnknown(Boolean((res as { entitlementUnknown?: boolean }).entitlementUnknown))");
    expect(page).toContain("scoreUnavailable={entitlementUnknown}");
  });
});
