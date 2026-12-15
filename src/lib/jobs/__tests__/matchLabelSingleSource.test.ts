// The band cutoffs are two numbers in one table (owner, 14 Dec: "change them in that one table only and
// prove no other copy of the cutoffs exists anywhere in the repo before you touch them").
//
// This test is that proof, and the guard that keeps it true. It scans src for:
//   - any file other than matchLabel.ts that prints a band word (STRONG/GOOD/FAIR MATCH);
//   - any file other than matchLabel.ts that maps a threshold onto the tier names.
// Visual grade tables elsewhere (MatchScoreBadge, FitDiagnosticsModal, TopTenCompatibleJobs) use their own
// wording and their own numbers for their own surfaces; they never print a band.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TABLE = "src/lib/jobs/matchLabel.ts";

/** Source with comments removed: a comment may quote a band, a statement may not print one. */
function code(file: string): string {
  return readFileSync(join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = walk(join(ROOT, "src"))
  .filter((f) => /\.(ts|tsx)$/.test(f))
  .filter((f) => !/\.test\.(ts|tsx)$/.test(f))
  .map((f) => f.slice(ROOT.length + 1));

describe("the band table is the only copy", () => {
  it("no file outside matchLabel.ts prints a band word", () => {
    const offenders = files
      .filter((f) => f !== TABLE)
      .filter((f) => /(STRONG|GOOD|FAIR) MATCH/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("no file outside matchLabel.ts decides a tier from a score", () => {
    const offenders = files
      .filter((f) => f !== TABLE)
      // "strong" and "fair" are the tier names and no other module returns them. ("good" alone is also the
      // fit-confidence grade in scoring.ts, a different scale with its own wording.)
      .filter((f) => /return\s+["'](?:strong|fair)["']/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  it("the table itself carries exactly the two cutoffs", () => {
    const text = readFileSync(join(ROOT, TABLE), "utf8");
    const cuts = [...text.matchAll(/score\s*>=\s*(\d+)\)\s*return\s+"(strong|good)"/g)].map((m) => [Number(m[1]), m[2]]);
    // Re-derived for MATCH_SCORE_VERSION 13 (owner, 15 Dec): 74 / 64, same percentile method as the grade table.
    expect(cuts).toEqual([[74, "strong"], [64, "good"]]);
  });
});
