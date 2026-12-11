import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(__dirname, "..", "page.tsx"), "utf8");
const phone = readFileSync(join(__dirname, "..", "..", "..", "components", "jobs", "PhoneVideoFilters.tsx"), "utf8");

describe("jobs page saved preselection is display only", () => {
  it("passes savedDisplay to the filter surfaces and never into the feed request", () => {
    const lines = src.split("\n").filter((l) => l.includes("savedDisplay"));
    // memo definition + the two surface props + the saved-rows derivation for the Current filters panel
    // (display-only there too) + the count of what is shown: never in filterValues, query params or the feed call.
    for (const l of lines) {
      expect(l).toMatch(
        /const savedDisplay = useMemo|savedDisplay=\{savedDisplay\}|Onboarding choices|savedControlDisplay\(|display only|savedDisplay\?\.|savedDisplay\[|if \(!savedDisplay\)|\[savedDisplay,|^\s*savedDisplay,$/
      );
    }
    expect(src).toContain("savedDisplay={savedDisplay}");
  });
  it("desktop bar note removed (owner, 28 Nov); the drawer note keeps edit opening Preferences", () => {
    expect(src).not.toContain('<SavedPrioritiesNote where="bar"');
    // Both sheets render the same note, and its edit opens the preferences editor.
    expect(src).toMatch(/const savedNote = useMemo[\s\S]{0,700}setPreferencesOpen\(true\)/);
    expect(src).toContain("savedPriorities={savedNote}");
  });
  it("dismisses saved display on patch and reset, and on apply only for a value the reader changed", () => {
    expect(src).toMatch(/handleFilterChange[\s\S]{0,160}dismissSaved\(/);
    expect(src).toMatch(/handleResetFilters = \(\) => \{\s*dismissSaved\(SAVED_CONTROL_KEYS\)/);
    // Apply submits the whole sheet, so dismissing every saved key would switch off a value nobody touched.
    expect(src).toMatch(/handleApplyAllFiltersNow[\s\S]{0,600}SAVED_CONTROL_KEYS\.filter/);
    expect(src).toMatch(/submitted !== saved/);
  });
});

describe("phone and laptop show the same saved selection (owner, 11 Dec)", () => {
  it("the phone filter sheet receives the same saved values as the bar", () => {
    expect(src).toMatch(/<PhoneVideoFilters[\s\S]{0,700}savedDisplay=\{savedDisplay\}/);
    expect(src).toMatch(/<JobFilterBar[\s\S]{0,900}savedDisplay=\{savedDisplay\}/);
  });
  it("Filters opens the filter surface on a phone instead of the saved-preferences editor", () => {
    expect(src).not.toContain("phoneSavedFilters");
    expect(src).toContain("onOpenMobileFilters={() => setMobileFiltersOpen(true)}");
    expect(src).toContain("isMobileFiltersOpen={mobileFiltersOpen}");
  });
  it("one badge expression counts the saved values on every width", () => {
    expect(src).toContain("activeCount={activeFiltersCount + savedShownCount}");
    expect(src).not.toContain("savedPreferenceCount");
  });
  it("the phone sheet marks a saved value, dismisses it for this visit, and offers the editor", () => {
    expect(phone).toContain('data-saved={c.saved ? "true" : undefined}');
    expect(phone).toContain("onDismissSaved?.(c.key");
    expect(phone).toContain("<SavedPrioritiesNote");
    // a saved value starts selected on its own control, so the sheet agrees with its chips
    expect(phone).toContain('checked={split(String(shown[key] || "")).includes(id)}');
  });
});
