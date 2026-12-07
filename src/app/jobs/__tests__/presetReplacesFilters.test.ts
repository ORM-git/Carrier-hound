import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Source-level contract: a Suggested Search resets every filter before applying its own, so stale
// category / work model / level / company never AND with the preset.
describe("suggested search replaces filters", () => {
  const src = readFileSync(join(process.cwd(), "src/app/jobs/page.tsx"), "utf8");
  const start = src.indexOf("const handleApplySavedFilter");
  const body = src.slice(start, src.indexOf("};", start));
  it("resets first, then sets search, category and remoteOnly from the preset", () => {
    expect(body.indexOf("handleResetFilters()")).toBeGreaterThan(-1);
    expect(body.indexOf("handleResetFilters()")).toBeLessThan(body.indexOf("setSearch(preset.search ?? \"\")"));
    expect(body).toContain('setSelectedCategory(preset.category ?? "")');
    expect(body).toContain("setRemoteOnly(preset.remoteOnly ?? false)");
  });
});
