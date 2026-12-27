import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The unit tests for the currency conversion all passed while the feature was inert: the page sent
// `(preferences as any)?.n`, a key that exists nowhere, so the param never left the client and the route fell back to
// USD. This pins the wiring half, which is where the bug was. A typo in the key now fails here instead of silently
// doing nothing.
//
// 18 Dec moved the contract: the page resolves ONE floor currency (request, then profile, then profile country, then
// USD - src/lib/salary/floorCurrency.ts) and every search sends that one value, so the slider's range, the chip and
// the number the server compares cannot disagree. The sites are still pinned individually, and the single resolve is
// pinned too: a second resolve is how the slider and the request drift apart again.
const PAGE = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");

describe("/jobs salary currency wiring", () => {
  it("sends the resolved floor currency from every search site", () => {
    const sites = Array.from(PAGE.matchAll(/salaryCurrency:\s*([^,\n]+),/g)).map((m) => m[1].trim());
    expect(sites.length).toBe(5);
    for (const expr of sites) {
      expect(expr).toBe("salaryFloorCurrency");
    }
  });

  it("resolves that currency once, off the saved value and the profile's country", () => {
    // 26 Dec (row 196): the page calls `floorCurrencyFromRequest(requestSearch, {...})` rather than
    // `resolveFloorCurrency({...})`, because the request's own currency now comes first - a rupee floor has to print as
    // rupees. The seam moved; the rule this cell pins did not: one resolve, off the saved value and the profile's
    // country, and nothing else in the file may resolve a floor currency of its own.
    const decls = Array.from(
      PAGE.matchAll(/const salaryFloorCurrency = floorCurrencyFromRequest\(requestSearch,\s*\{([\s\S]*?)\}\)/g)
    );
    expect(decls.length).toBe(1);
    const body = decls[0][1];
    expect(body).toContain("saved: preferences?.salaryCurrency");
    expect(body).toContain("country: preferences?.country");
    expect(body).toContain("countryCode:");
    // It is the request's currency that is read first, so the search string has to be the one the page actually holds.
    expect(PAGE).toContain("const [requestSearch] = useState(");
    // Nothing else in the file may resolve a floor currency of its own - either spelling. This is the half that would
    // otherwise pass by going to zero and stay passing when a stray call made it one.
    expect(Array.from(PAGE.matchAll(/resolveFloorCurrency\(/g)).length).toBe(0);
    expect(Array.from(PAGE.matchAll(/floorCurrencyFromRequest\(/g)).length).toBe(1);
  });

  it("has no cast-and-guess key left anywhere in the file", () => {
    expect(PAGE).not.toContain("(preferences as any)?.n");
    expect(PAGE).not.toMatch(/salaryCurrency:\s*\(preferences as any\)/);
  });

  it("keeps each site's comment and indentation with its sibling keys", () => {
    const lines = PAGE.split("\n");
    let checked = 0;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes("salaryCurrency: salaryFloorCurrency,")) continue;
      checked += 1;
      const indent = lines[i].length - lines[i].trimStart().length;
      const comment = lines[i - 1];
      expect(comment.trim()).toBe(
        "// The number carries the currency it was entered in, so the server does not read an INR target as USD."
      );
      expect(comment.length - comment.trimStart().length).toBe(indent);
      const sibling = lines[i + 1];
      expect(sibling.length - sibling.trimStart().length).toBe(indent);
    }
    expect(checked).toBe(5);
  });
});
