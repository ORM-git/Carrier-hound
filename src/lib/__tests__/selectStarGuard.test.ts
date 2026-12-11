import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative } from "path";

// Guard for Database sheet rank 73 (SELECT * discipline): every
// .select("*") call site in server code must be reviewed and recorded in
// docs/select-star-discipline.md. A new unreviewed full-row read fails CI.
// See the doc for the per-site classification.

const ROOT = join(__dirname, "..", "..", "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  const entries = readdirSync(dir);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walk(full));
    else if ((entry.endsWith(".ts") || entry.endsWith(".tsx")) && !entry.endsWith(".test.ts") && !entry.endsWith(".test.tsx")) out.push(full);
  }
  return out;
}

// Allowlist: relative path -> the number of reviewed .select("*") sites in it. Keyed by file and count
// rather than by line: a line number moves whenever anything above it changes, and a moved call is not a
// new review. A new site in a listed file still fails (the count no longer matches), and a file that is
// not listed fails outright.
const ALLOWLIST: Record<string, number> = {
  "src/lib/account/exportHandler.ts": 2,
  "src/lib/account/deleteHandler.ts": 1,
  "src/lib/resume/storage.ts": 1,
  "src/lib/tracker/storage.ts": 1,
  "src/lib/cron/digestStorage.ts": 1,
  "src/lib/events/failedEvents.ts": 1,
};

const STAR_RE = /\.select\(\s*(["'`])\*\1\s*\)/g;

function findSites(file: string): string[] {
  const rel = relative(ROOT, file).split("\\").join("/");
  const lines = readFileSync(file, "utf8").split("\n");
  const hits: string[] = [];
  lines.forEach((line, i) => {
    STAR_RE.lastIndex = 0;
    if (STAR_RE.test(line)) hits.push(`${rel}:${i + 1}`);
  });
  return hits;
}

/** relative path -> number of sites, for every file that has at least one. */
function countByFile(sites: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const site of sites) {
    const file = site.slice(0, site.lastIndexOf(":"));
    out[file] = (out[file] || 0) + 1;
  }
  return out;
}

describe("SELECT * discipline guard (DB sheet rank 73)", () => {
  it("every .select(\"*\") site is allowlisted and documented", () => {
    const found: string[] = [];
    walk(join(ROOT, "src")).forEach((file) => found.push(...findSites(file)));
    const byFile = countByFile(found);
    const unreviewed = Object.keys(byFile).filter((file) => ALLOWLIST[file] !== byFile[file]);
    expect(
      unreviewed,
      `unreviewed .select("*") site(s): ${unreviewed
        .map((f) => `${f} has ${byFile[f]}, allowlisted ${ALLOWLIST[f] ?? 0}`)
        .join("; ")} - name the columns instead, or record the justification in docs/select-star-discipline.md and this allowlist`,
    ).toEqual([]);
  });

  it("the doc records every allowlisted file", () => {
    const doc = readFileSync(join(ROOT, "docs", "select-star-discipline.md"), "utf8");
    Object.keys(ALLOWLIST).forEach((file) => {
      expect(doc.includes(file), `${file} missing from docs/select-star-discipline.md`).toBe(true);
    });
  });
});
