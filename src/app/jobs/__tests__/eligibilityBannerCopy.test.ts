import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// appliedEligibility.filteredOut is the drop inside the served page (search route.ts:836) or the accumulated drop
// across scanned candidates (:968), never a corpus count: the route's own comment at :975 says the DB count ignores
// the country filter. So the banner says what it is eligible in, and prints no number at all. Owner decision, 10 Dec.
const PAGE = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");

describe("eligibility banner copy", () => {
  it("states eligibility without a hidden count", () => {
    const line = PAGE.split("\n").find((l) => l.includes("Showing jobs eligible in"));
    expect(line).toBeTruthy();
    expect(line!).toContain('{appliedEligibility.countries.join(", ")} (+ worldwide remote)');
    expect(line!).not.toContain("filteredOut");
    expect(line!).not.toContain("hidden");
    // No digits anywhere on the line: a count worded differently ("- 12 filtered", "12 more") would otherwise slip
    // past the two checks above. The banner names eligibility, never a quantity.
    expect(line!).not.toMatch(/\d/);
  });

  it("still renders only when a country list is present", () => {
    expect(PAGE).toContain("appliedEligibility && appliedEligibility.countries && appliedEligibility.countries.length > 0");
  });
});
