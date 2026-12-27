// @vitest-environment node
//
// "Verified Employer" is the mask, not a company name. It is the value jobs_public substitutes when it withholds an
// employer (src/lib/jobs/radarCompanies.ts), and every card treats it as a sentinel rather than an identity.
//
// So a mapper that writes `company: row.company || "Verified Employer"` is doing something different from masking: it
// takes a row we could not name and dresses the absence as a verification claim. Measured on the table before this
// cell was written: 756,517 active jobs, zero with a null or blank company - so no row was actually mislabelled, and
// the point of the cell is that none can be, and that the claim cannot come back with the next mapper.
//
// Owner, 21 Dec 2026: "Hata doo abhi" - remove it now. The mask itself is untouched: `company: "Verified Employer"`
// with no fallback behind it is the mask working, and that is what the negative half below allows.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

/** Every file that builds a company field for a card. Add a mapper here when one is written. */
const MAPPERS = [
  "src/app/api/jobs/recommended/route.ts",
  "src/app/api/jobs/search/route.ts",
  "src/app/api/jobs/top10/route.ts",
  "src/app/api/radar/jobs/route.ts",
  "src/lib/jobs/deadlineFallback.ts",
  "src/lib/jobs/service.ts",
  "src/lib/cron/digestStorage.ts",
  "src/components/matcher/MatchScoreBadge.tsx",
];

/** A company field whose empty case falls back to the mask sentinel. */
const FALLBACK = /company:\s*[^,\n]*\|\|\s*"Verified Employer"/;

describe("no mapper dresses a missing company as a verification claim", () => {
  for (const file of MAPPERS) {
    it(file, () => {
      const offenders = readFileSync(file, "utf8")
        .split("\n")
        .map((line, index) => ({ line: line.trim(), number: index + 1 }))
        .filter(({ line }) => !line.startsWith("//") && !line.startsWith("*") && FALLBACK.test(line))
        .map(({ line, number }) => `${file}:${number} ${line}`);

      expect(offenders).toEqual([]);
    });
  }

  it("still allows the mask itself, which is a value and not a fallback", () => {
    const masked = 'company: "Verified Employer",';
    expect(FALLBACK.test(masked)).toBe(false);
  });
});
