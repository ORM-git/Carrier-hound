import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The unit tests for the currency conversion all passed while the feature was inert: the page sent
// `(preferences as any)?.n`, a key that exists nowhere, so the param never left the client and the route fell back to
// USD. This pins the wiring half, which is where the bug was. A typo in the key now fails here instead of silently
// doing nothing.
const PAGE = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");

describe("/jobs salary currency wiring", () => {
  it("sends the currency off the typed preferences field", () => {
    const sites = Array.from(PAGE.matchAll(/salaryCurrency:\s*([^,\n]+),/g)).map((m) => m[1].trim());
    expect(sites.length).toBe(5);
    for (const expr of sites) {
      expect(expr).toBe("preferences?.salaryCurrency ?? null");
    }
  });

  it("has no cast-and-guess key left anywhere in the file", () => {
    expect(PAGE).not.toContain("(preferences as any)?.n");
    expect(PAGE).not.toMatch(/salaryCurrency:\s*\(preferences as any\)/);
  });

  it("keeps each site's comment and indentation with its sibling keys", () => {
    const lines = PAGE.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes("salaryCurrency: preferences?.salaryCurrency ?? null,")) continue;
      const indent = lines[i].length - lines[i].trimStart().length;
      const comment = lines[i - 1];
      expect(comment.trim()).toBe(
        "// The number carries the currency it was entered in, so the server does not read an INR target as USD."
      );
      expect(comment.length - comment.trimStart().length).toBe(indent);
      const sibling = lines[i + 1];
      expect(sibling.length - sibling.trimStart().length).toBe(indent);
    }
  });
});
