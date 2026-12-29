import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Owner-facing rule (main, 29 Dec 2026): one spelling of a filter on a request, and the route honours it.
// The recommended builder sent the country twice - `countryCode` and `country_code` - and the route reads
// countryCode first, so the second copy answered nothing. It was removed rather than left in place, because a
// second inert copy is the line a later edit changes while the request keeps answering the first.
describe("a feed request names its country once", () => {
  const service = readFileSync(join(process.cwd(), "src/lib/jobs/service.ts"), "utf8");
  const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");

  it("the recommended request builder never sends the second spelling", () => {
    expect(service).not.toContain('recParams.set("country_code"');
  });

  it("the route still reads the spelling the builder sends, first", () => {
    const read = route.match(/searchParams\.get\("countryCode"\)\s*\|\|\s*searchParams\.get\("country_code"\)/);
    expect(read).not.toBeNull();
  });
});
