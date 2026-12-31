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
  it("a city picked on the globe drops the saved country for that navigation, and nothing else", () => {
    // The globe's city link (?city=...) is an explicit act: the reader picked that city on the map. A saved
    // Country=IN narrowing San Francisco is a contradiction - it matched nothing, so the drawer's "Explore all
    // 32,409 jobs" landed on an empty feed. Only the country key is dismissed, and only when city= is present:
    // the saved row is untouched and every other route still applies it.
    expect(src).toMatch(/if \(params\.get\("city"\)\) setDismissedSaved\(\(prev\) => \(prev\.includes\("countryCode"\)/);
    // The city itself still reaches the feed as a location, and the saved country is dismissed rather than
    // rewritten: nothing in this branch sets a filter value or a URL parameter.
    expect(src).toMatch(/const qLocation = params\.get\("location"\) \|\| params\.get\("city"\)/);
    expect(src).not.toMatch(/params\.get\("city"\)[^\n]*setSelectedCountryCode/);
  });

  it("dismisses explicit controls, but resets the session back to saved display", () => {
    expect(src).toMatch(/handleFilterChange[\s\S]{0,120}dismissSaved\(/);
    expect(src).toMatch(/handleResetFilters = \(\) => \{\s*resetSessionFilters\(\)/);
    expect(src).toMatch(/resetSessionFilters = \(\) => \{\s*setDismissedSaved\(\[\]\)/);
    expect(src).toMatch(/handleClearSavedPriorities = \(\) => \{\s*resetSessionFilters\(\);\s*dismissSaved\(SAVED_CONTROL_KEYS\)/);
    // An Apply dismisses what the reader changed, not all four (row 559). sheetApplyKeepsSavedFilters.test.tsx holds it.
    expect(src).not.toMatch(/handleApplyAllFilters[\s\S]{0,900}dismissSaved\(SAVED_CONTROL_KEYS\)/);
  });
});
