import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "fs";
import { join, relative } from "path";
import { tmpdir } from "os";

// Guard for Database sheet rank 73 (SELECT * discipline): every
// .select("*") call site in server code must be reviewed and recorded in
// docs/select-star-discipline.md. A new unreviewed full-row read fails CI.
// See the doc for the per-site classification.
//
// Row 340: a site used to be keyed "relative/path.ts:line". A line number is where a statement sits on a page, not
// what it is, so a patch that added one import above a reviewed site reported that site as new, and naming its columns
// then left the old entry stale and failed the guard the other way ("expected 4 to be 5"). A guard that fires when
// code moves is a guard people learn to appease rather than read, and the next genuine star select arrives in the same
// noise. A site is keyed by where it is in the code now:
//
//   src/lib/account/exportHandler.ts::handleAccountExportRequest::.select("*")#0
//
// The file, the enclosing function, the statement's own text, and an occurrence index for the rare function that holds
// the same statement twice. The doc keeps the line as a locator, not as the identity.

const ROOT = join(__dirname, "..", "..", "..");

// Allowlist: stable site keys, mirrored in docs/select-star-discipline.md.
const ALLOWLIST = new Set([
  'src/lib/account/exportHandler.ts::handleAccountExportRequest::.select("*")#0',
  'src/lib/account/exportHandler.ts::handleAccountExportRequest::.select("*")#1',
  'src/lib/resume/storage.ts::getCandidateProfile::.select("*")#0',
  'src/lib/cron/digestStorage.ts::getTodayDigest::.select("*")#0',
]);

const STAR_RE = /\.select\(\s*(["'`])\*\1\s*\)/;

/** A line that opens a named scope: function declarations, const/let arrow and function expressions, and class or
 * object method shorthand. Control-flow keywords are excluded - `for (const x of y) {` is a scope, not a function. */
const DECLARATIONS = [
  /(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z0-9_$]+)/,
  /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\()/,
  /^\s*(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*(?!(?:if|for|while|switch|catch|else|do|try|finally|with|return)\b)([A-Za-z0-9_$]+)\s*\([^;]*\)\s*(?::\s*[^{;]+)?\{\s*$/,
];

function declaredName(line: string): string | null {
  for (const re of DECLARATIONS) {
    const m = line.match(re);
    if (m) return m[1];
  }
  return null;
}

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

export interface StarSite {
  key: string;
  file: string;
  line: number;
}

/** Sites in one file, in source order, each keyed by file, enclosing function and statement. */
function sitesInFile(rootDir: string, file: string): StarSite[] {
  const rel = relative(rootDir, file).split("\\").join("/");
  const lines = readFileSync(file, "utf8").split("\n");
  /** Open scopes, innermost last. `name` is null for scopes that declare nothing. */
  const scopes: { name: string | null }[] = [];
  let pendingName: string | null = null;
  const seen = new Map<string, number>();
  const hits: StarSite[] = [];

  lines.forEach((line, index) => {
    if (STAR_RE.test(line)) {
      let fn = "<module>";
      for (let i = scopes.length - 1; i >= 0; i--) {
        if (scopes[i].name) {
          fn = scopes[i].name as string;
          break;
        }
      }
      const base = `${rel}::${fn}::.select("*")`;
      const occurrence = seen.get(base) || 0;
      seen.set(base, occurrence + 1);
      hits.push({ key: `${base}#${occurrence}`, file: rel, line: index + 1 });
    }

    const name = declaredName(line);
    if (name) pendingName = name;

    // Brace accounting for the scope stack. String and comment contents are not parsed: this is a locator for a
    // reviewed call site, not a TypeScript parser, and a scope misread names a site more specifically, never less.
    const opens = (line.match(/\{/g) || []).length;
    const closes = (line.match(/\}/g) || []).length;
    // A declaration's name belongs to the scope that opens where braces nest deeper, not to a balanced `= {}` default
    // parameter on the way there: `handleAccountExportRequest(\n  deps = {}\n) {` must name the function, not spend its
    // name on the default parameter.
    const establishesScope = opens > closes;
    for (let i = 0; i < opens; i++) {
      const scopeName = establishesScope && i === 0 ? pendingName : null;
      scopes.push({ name: scopeName });
      if (scopeName) pendingName = null;
    }
    for (let i = 0; i < closes && scopes.length; i++) scopes.pop();
  });

  return hits;
}

/** Every `.select("*")` site under `<rootDir>/src`. */
function findStarSites(rootDir: string): StarSite[] {
  const found: StarSite[] = [];
  walk(join(rootDir, "src")).forEach((file) => found.push(...sitesInFile(rootDir, file)));
  return found;
}

describe("SELECT * discipline guard (DB sheet rank 73)", () => {
  it('every .select("*") site is allowlisted and documented', () => {
    const found = findStarSites(ROOT);
    const undocumented = found.filter((s) => !ALLOWLIST.has(s.key));
    expect(
      undocumented.map((s) => `${s.key} (at ${s.file}:${s.line})`),
      `new unreviewed .select("*") site(s): ${undocumented.map((s) => `${s.key} (at ${s.file}:${s.line})`).join(", ")} - ` +
        `name the columns instead, or record the justification in docs/select-star-discipline.md and this allowlist`,
    ).toEqual([]);
    const stale = [...ALLOWLIST].filter((key) => !found.some((s) => s.key === key));
    expect(
      stale,
      `allowlisted site(s) no longer present in src/**: ${stale.join(", ")} - ` +
        `remove them from this allowlist and from docs/select-star-discipline.md`,
    ).toEqual([]);
  });

  it("the doc records every allowlisted site", () => {
    const doc = readFileSync(join(ROOT, "docs", "select-star-discipline.md"), "utf8");
    ALLOWLIST.forEach((key) => {
      expect(doc.includes(key), `${key} missing from docs/select-star-discipline.md`).toBe(true);
    });
  });

  // Row 340's own regression: the property the old path:line key did not have. A reviewed site keeps its identity when
  // code moves above it, which is the whole reason the key changed.
  it("a reviewed site keeps its key when imports are added above it", () => {
    const dir = mkdtempSync(join(tmpdir(), "select-star-"));
    try {
      mkdirSync(join(dir, "src", "lib"), { recursive: true });
      const file = join(dir, "src", "lib", "reader.ts");
      const source = (imports: string) => `${imports}export async function readRows(client: any) {
  return client.from("t").select("*").eq("id", 1);
}
`;
      writeFileSync(file, source(""));
      const before = sitesInFile(dir, file);
      writeFileSync(file, source('import { join } from "path";\nimport { tmpdir } from "os";\n'));
      const after = sitesInFile(dir, file);

      expect(before).toHaveLength(1);
      expect(after.map((s) => s.key)).toEqual(before.map((s) => s.key));
      // The line moved, which is exactly what the old key would have reported as a new site.
      expect(after[0].line).toBeGreaterThan(before[0].line);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
