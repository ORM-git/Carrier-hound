import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A Suggested Search resets session filters before applying its own. Saved priorities are not cleared.
describe("suggested search replaces filters", () => {
  const src = readFileSync(join(process.cwd(), "src/app/jobs/page.tsx"), "utf8");
  const start = src.indexOf("const handleApplySavedFilter");
  const body = src.slice(start, src.indexOf("};", start));
  it("resets first, then sets search, category and remoteOnly from the preset", () => {
    expect(body.indexOf("resetSessionFilters()")).toBeGreaterThan(-1);
    expect(body.indexOf("resetSessionFilters()")).toBeLessThan(body.indexOf("setSearch(preset.search ?? \"\")"));
    expect(body).not.toContain("dismissSaved(");
    expect(body).toContain('setSelectedCategory(preset.category ?? "")');
    expect(body).toContain("setRemoteOnly(preset.remoteOnly ?? false)");
  });
});
