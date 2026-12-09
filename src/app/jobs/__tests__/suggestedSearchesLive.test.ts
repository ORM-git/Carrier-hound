import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Source-level contract for the Suggested Searches sidebar (owner, 9 Dec): live per-user
// suggestions replace the hardcoded engineering list; the section fails open (hidden) when
// the endpoint is unavailable; every rendered suggestion applies its category filter via the
// unchanged handleApplySavedFilter (pinned by presetReplacesFilters.test.ts).
describe("suggested searches are live, never hardcoded", () => {
  const src = readFileSync(join(process.cwd(), "src/app/jobs/page.tsx"), "utf8");

  it("no hardcoded preset list remains", () => {
    expect(src).not.toContain("SAVED_PRESETS");
    expect(src).not.toContain("Full Stack Engineer, US");
    expect(src).not.toContain("Staff Distributed Systems");
  });

  it("fetches /api/jobs/suggested-searches and passes saved roles for signed-in users", () => {
    expect(src).toContain("/api/jobs/suggested-searches");
    expect(src).toContain("preferences?.roles");
    expect(src).toContain("encodeURIComponent(roles.join");
  });

  it("renders the section only when suggestions loaded non-empty (fail-open when unavailable)", () => {
    expect(src).toContain("suggestedSearches && suggestedSearches.length > 0");
    expect(src).toContain("suggestedSearches.map((preset)");
    // heading and aria wiring unchanged
    expect(src).toContain('aria-labelledby="suggested-searches-title"');
    expect(src).toContain("Suggested Searches");
  });

  it("clicks still go through handleApplySavedFilter", () => {
    expect(src).toContain("onClick={() => handleApplySavedFilter(preset)}");
  });
});
