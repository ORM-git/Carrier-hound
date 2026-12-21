import { describe, it, expect } from "vitest";
import { readdirSync, existsSync } from "fs";
import { join } from "path";

// Guard for the two data directories.
//
// src/data is the one the app imports ("@/*" resolves to src, and "@/data/*"
// resolves to src/data alone). data/ at the repo root is for the JSON the
// ingest scripts read by path, and for nothing else.
//
// Why: a module that exists in both directories is dead in one of them and
// silent in both. The root copy is never imported, so it is the copy a person
// opens and edits, and it drifts. data/companies.ts, data/categories.ts and
// data/jobs.ts had all drifted from their src/data twins before they were
// deleted, and data/guides/articles.ts had drifted far enough to still claim
// "crawlers ... continuous polling cycles every 10 to 15 minutes" after the
// live copy had been rewritten. Three copy replacements landed in the live file
// and missed the dead one for exactly that reason.
//
// A root module that a src/data module already provides is a second copy.
// JSON under data/ is not covered: the ingest scripts read those by path.

const ROOT = join(__dirname, "..", "..", "..");
const MODULE = /\.(ts|tsx|mts|cts)$/;

function rootDataModules(): string[] {
  return readdirSync(join(ROOT, "data")).filter((f) => MODULE.test(f));
}

// The predicate: a root module name that src/data also holds.
function duplicates(rootModules: string[]): string[] {
  return rootModules.filter((f) => existsSync(join(ROOT, "src", "data", f)));
}

describe("a data module lives in one directory", () => {
  it("no module under data/ duplicates one under src/data", () => {
    const dupes = duplicates(rootDataModules());

    expect(
      dupes,
      `second copy of a data module: ${dupes
        .map((f) => `data/${f} (also src/data/${f})`)
        .join(", ")} - src/data is the copy "@/" resolves to; keep it and delete the root copy`,
    ).toEqual([]);
  });

  // The detector has to flag a module that both directories hold, or the guard
  // above passes because nothing is checked.
  it("the detector catches a module that is in both directories", () => {
    expect(duplicates(["companies.ts", "observed-apply-hosts.json"])).toEqual(["companies.ts"]);
  });
});
