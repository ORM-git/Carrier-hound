import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "..", "page.tsx"), "utf8");

/**
 * Saved preferences are filters (owner, 11 Dec 15:16): they show as selected on the bar, they narrow the
 * Recommended feed, and savedDisplay travels to the bar and the panel. These assertions check that wiring
 * rather than the wording of any comment, so the owner's own comment can be rewritten without a test failing
 * and a comment can never again stand in for the behaviour.
 */
describe("jobs page saved preferences are filters and travel to the bar", () => {
  it("passes savedDisplay to the filter bar and the panel's saved rows", () => {
    expect(src).toContain("savedDisplay={savedDisplay}");
    expect(src).toMatch(/savedFilterRows[\s\S]{0,400}savedDisplay\?\./);
  });

  it("never puts a saved value into the submitted filter state or the URL", () => {
    // savedDisplay is an input to the controls and to the saved rows, not a value we submit or link to:
    // the feed applies it server-side from the saved row, so a saved value in filterValues or in a query
    // param would double-apply it and make it strict.
    const lines = src.split("\n").filter((l) => l.includes("savedDisplay") && !/^\s*(\/\/|\*)/.test(l));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) {
      expect(l).not.toMatch(/URLSearchParams|searchParams\.set|params\.set|filterValues\s*=|\.append\(/);
    }
  });

  it("gives the bar a remove control that goes through the page's dismissSaved", () => {
    expect(src).toContain("onClearSaved={(key) => dismissSaved([key])}");
  });

  it("desktop bar note removed (owner, 28 Nov); the drawer note keeps edit opening Preferences", () => {
    expect(src).not.toContain('<SavedPrioritiesNote where="bar"');
    expect(src).toMatch(/savedPriorities=\{[\s\S]{0,200}setPreferencesOpen\(true\)/);
  });

  it("dismisses saved display on patch, reset and apply-all", () => {
    expect(src).toMatch(/handleFilterChange[\s\S]{0,120}dismissSaved\(/);
    expect(src).toMatch(/handleResetFilters = \(\) => \{\s*dismissSaved\(SAVED_CONTROL_KEYS\)/);
    expect(src).toMatch(/handleApplyAllFilters[\s\S]{0,120}dismissSaved\(SAVED_CONTROL_KEYS\)/);
  });
});
