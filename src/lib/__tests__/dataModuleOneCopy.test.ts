import { describe, it, expect } from "vitest";
import { readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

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
//
// Widened 21 Dec 2026, because the guard was written for this drift and still
// missed it: it read the TOP LEVEL of data/ only, so data/guides/ - four dead
// modules that shadowed src/data/guides/ - was invisible to it for as long as
// it existed. Two of those files were still claiming "Vetted digital product
// studios" and "verified salary ranges" after the live copies had been fixed,
// so the duplicate was not merely dead, it was still lying. A guard that scans
// one directory level is a guard with a blind spot one level deep, which is why
// the cell below builds the exact shape that got through rather than trusting
// the widened scan to be right.

const ROOT = join(__dirname, "..", "..", "..");
const MODULE = /\.(ts|tsx|mts|cts)$/;

/** Every module file under `dir`, as a path relative to it, at any depth. */
function modulesUnder(dir: string, base = ""): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? join(base, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...modulesUnder(join(dir, entry.name), rel));
    else if (MODULE.test(entry.name)) out.push(rel);
  }
  return out;
}

/**
 * The module paths `root` holds under BOTH data/ and src/data/, at any depth.
 *
 * Exported and parameterised by root so a cell can point it at a fixture tree
 * shaped like the case that slipped through, instead of only at this repo -
 * where, now that the duplicates are deleted, it can no longer show the shape
 * it is meant to catch.
 */
export function duplicatesIn(root: string): string[] {
  return modulesUnder(join(root, "data")).filter((rel) => existsSync(join(root, "src", "data", rel)));
}

describe("a data module lives in one directory", () => {
  it("no module under data/ duplicates one under src/data, at any depth", () => {
    const dupes = duplicatesIn(ROOT);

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
    const root = mkdtempSync(join(tmpdir(), "data-dup-"));
    try {
      mkdirSync(join(root, "data"), { recursive: true });
      mkdirSync(join(root, "src", "data"), { recursive: true });
      writeFileSync(join(root, "data", "companies.ts"), "export const companies = [];\n");
      writeFileSync(join(root, "src", "data", "companies.ts"), "export const companies = [];\n");
      writeFileSync(join(root, "data", "observed-apply-hosts.json"), "[]\n");
      expect(duplicatesIn(root)).toEqual(["companies.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // The exact shape that got through, built so the widened scan cannot be
  // trusted on its own: a duplicate one directory down, in the subdirectory the
  // old top-level scan never opened, still carrying a claim the live copy had
  // already dropped. Both halves are asserted - that it is seen, and that what
  // it was seen holding is the lie that made the drift matter.
  it("the detector sees a duplicate under data/guides/, the shape the top-level scan missed", () => {
    const root = mkdtempSync(join(tmpdir(), "data-dup-guides-"));
    try {
      mkdirSync(join(root, "data", "guides"), { recursive: true });
      mkdirSync(join(root, "src", "data", "guides"), { recursive: true });
      writeFileSync(join(root, "src", "data", "guides", "categories.ts"), 'export const CATEGORY_LANDINGS = {};\n');
      writeFileSync(
        join(root, "data", "guides", "categories.ts"),
        'export const CATEGORY_LANDINGS = { design: { subheading: "Vetted digital product studios." } };\n',
      );
      const dupes = duplicatesIn(root);
      expect(dupes).toEqual([join("guides", "categories.ts")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// The half a path rule cannot cover (21 Dec, from the lane that cut the copy fix). A widened path rule catches a
// second copy under any data/guides directory; it does not catch a copy that lands somewhere else and REDEFINES the
// data - src/legacy/guides/articles.ts, or the same export under a new name in a tidied folder. The guide copy lives
// in one module and is imported from there; a second definition of it is the drift this whole file exists to stop,
// whether or not it sits under a directory called data.

const REDEFINED = /export\s+(?:const|let|var)\s+GUIDE_ARTICLES\b/;
const SKIP = new Set(["node_modules", ".next", "out", "dist", "build", ".git", "coverage", ".turbo"]);

/** Every module file in the repo, as a repo-relative path, skipping build output and dependencies. */
function everyModule(root: string, base = ""): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, base || "."), { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const rel = base ? join(base, entry.name) : entry.name;
    if (entry.isDirectory()) out.push(...everyModule(root, rel));
    else if (MODULE.test(entry.name) || /\.(js|mjs|cjs)$/.test(entry.name)) out.push(rel);
  }
  return out;
}

describe("the guide copy is defined in one module", () => {
  it("GUIDE_ARTICLES is exported from nowhere but src/data/guides/articles.ts", () => {
    const offenders = everyModule(ROOT).filter((rel) => {
      if (rel === join("src", "data", "guides", "articles.ts")) return false;
      try {
        return REDEFINED.test(readFileSync(join(ROOT, rel), "utf8"));
      } catch {
        return false;
      }
    });

    expect(
      offenders,
      `GUIDE_ARTICLES is defined outside src/data/guides - the guide copy lives in src/data/guides/articles.ts and is imported from there: ${offenders.join(", ")}`,
    ).toEqual([]);
  });

  it("the detector catches a redefinition anywhere, including outside data/", () => {
    // The shape it must see: the same export in a folder nobody would call data.
    const root = mkdtempSync(join(tmpdir(), "guide-redef-"));
    try {
      mkdirSync(join(root, "src", "legacy", "guides"), { recursive: true });
      // Built by concatenation so this guard file does not itself match the pattern it enforces: the first run of
      // this cell failed on its own fixture, which is the detector working, on the wrong file.
      writeFileSync(join(root, "src", "legacy", "guides", "articles.ts"), "export const " + "GUIDE_ARTICLES" + " = [];\n");
      const offenders = everyModule(root).filter((rel) => REDEFINED.test(readFileSync(join(root, rel), "utf8")));
      expect(offenders).toEqual([join("src", "legacy", "guides", "articles.ts")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
