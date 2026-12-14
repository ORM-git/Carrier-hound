import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "..", "page.tsx"), "utf8");

// Owner, 11 Dec 15:16: saved preferences and filters are the same thing - saved choices show as selected and
// decide which jobs are shown. So savedDisplay may also be READ to explain an empty list ("your saved country
// narrows this"), which is why the memo's own dependency array is allowed below. What must stay true: the
// value never becomes a filter value or a query parameter - it travels to the bar and the panel only.
describe("jobs page saved preselection", () => {
  it("passes savedDisplay to the filter bar and the panel's saved rows, and nowhere else", () => {
    const lines = src.split("\n").filter((l) => l.includes("savedDisplay"));
    // memo definition + prop + savedFilterRows derivation for the Current filters panel (display-only there
    // too): never in filterValues, query params or the drawer
    for (const l of lines) {
      expect(l).toMatch(/const savedDisplay = useMemo|savedDisplay=\{savedDisplay\}|Onboarding choices|savedControlDisplay\(|display only|savedDisplay\?\.|\[.*savedDisplay.*\]\);/);
    }
    expect(src).toContain("savedDisplay={savedDisplay}");
  });
  it("desktop bar note removed (owner, 28 Nov); the drawer note keeps edit opening Preferences", () => {
    expect(src).not.toContain('<SavedPrioritiesNote where="bar"');
    expect(src).toMatch(/savedPriorities=\{[\s\S]{0,200}setPreferencesOpen\(true\)/);
  });
  it("dismisses explicit controls, but resets the session back to saved display", () => {
    expect(src).toMatch(/handleFilterChange[\s\S]{0,120}dismissSaved\(/);
    expect(src).toMatch(/handleResetFilters = \(\) => \{\s*resetSessionFilters\(\)/);
    expect(src).toMatch(/resetSessionFilters = \(\) => \{\s*setDismissedSaved\(\[\]\)/);
    expect(src).toMatch(/handleClearSavedPriorities = \(\) => \{\s*resetSessionFilters\(\);\s*dismissSaved\(SAVED_CONTROL_KEYS\)/);
    expect(src).toMatch(/handleApplyAllFilters[\s\S]{0,120}dismissSaved\(SAVED_CONTROL_KEYS\)/);
  });
});
