/**
 * Repo-vs-live drift row (Database sheet): schema.sql is the hand-run
 * baseline and today covers only jobs/profiles; all other tables come from
 * migrations. This guard keeps the drift explicit and one-directional:
 * every migration-created table must be in schema.sql or listed in
 * docs/schema-drift-baseline.md, the doc must not carry stale entries, and
 * the uncovered-table count must never rise above the recorded baseline.
 */
import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as path from "path";

const MIGRATIONS = "supabase/migrations";
const SCHEMA = "supabase/schema.sql";
const DOC = "docs/schema-drift-baseline.md";

const CREATE_TABLE = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)/gi;

/**
 * Comments are stripped before scanning. Without this the scanner matches prose: a header line that lists
 * "CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS, ..." is read as a statement, and the captured name
 * comes back as `IF` - a table no migration creates, named in a failure message as if the code had observed it.
 * That is the same class of defect as a check that cannot fail: it reports on something that is not there.
 */
function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

function migrationTables(): { table: string; file: string }[] {
  const out: { table: string; file: string }[] = [];
  const seen = new Set<string>();
  for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = stripComments(fs.readFileSync(path.join(MIGRATIONS, file), "utf8"));
    CREATE_TABLE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CREATE_TABLE.exec(sql)) !== null) {
      if (!seen.has(m[1])) {
        seen.add(m[1]);
        out.push({ table: m[1], file });
      }
    }
  }
  return out;
}

function schemaTables(): Set<string> {
  const sql = stripComments(fs.readFileSync(SCHEMA, "utf8")).toLowerCase();
  const out = new Set<string>();
  CREATE_TABLE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CREATE_TABLE.exec(sql)) !== null) out.add(m[1]);
  return out;
}

function docEntries() {
  const doc = fs.readFileSync(DOC, "utf8");
  const block = doc.match(/```guard\n([\s\S]*?)```/);
  expect(block, "docs/schema-drift-baseline.md must contain a ```guard block").toBeTruthy();
  const lines = block![1].split("\n").map((l) => l.trim()).filter(Boolean);
  const countLine = lines.find((l) => l.startsWith("baseline-count:"));
  const baseline = parseInt(countLine!.split(":")[1].trim(), 10);
  const entries = lines
    .filter((l) => l.startsWith("table:"))
    .map((l) => {
      const parts = l.replace(/^table:\s*/, "").split("|").map((p) => p.trim());
      return { table: parts[0], file: parts[1] };
    });
  return { baseline, entries };
}

function tablesIn(sql: string): string[] {
  const out: string[] = [];
  CREATE_TABLE.lastIndex = 0;
  let m: RegExpExecArray | null;
  const body = stripComments(sql);
  while ((m = CREATE_TABLE.exec(body)) !== null) out.push(m[1]);
  return out;
}

describe("schema drift baseline", () => {
  it("the scanner ignores prose in comments and still reads a real statement", () => {
    const prose = "-- Idempotent: CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT EXISTS.\n";
    expect(tablesIn(prose)).toEqual([]);
    expect(tablesIn(prose + "CREATE TABLE IF NOT EXISTS public.example_table (id int);")).toEqual(["example_table"]);
  });

  it("every migration-created table is in schema.sql or in the baseline doc", () => {
    const covered = schemaTables();
    const { entries } = docEntries();
    for (const { table, file } of migrationTables()) {
      if (covered.has(table)) continue;
      const entry = entries.find((e) => e.table === table);
      expect(
        entry,
        `table ${table} (${file}) is in neither schema.sql nor docs/schema-drift-baseline.md`
      ).toBeTruthy();
    }
  });

  it("baseline doc entries still match migrations (no stale entries) and cite the owning file", () => {
    const live = migrationTables();
    for (const e of docEntries().entries) {
      const hit = live.find((t) => t.table === e.table);
      expect(hit, `doc lists ${e.table} but no migration creates it`).toBeTruthy();
      expect(hit!.file).toBe(e.file);
    }
  });

  // The count is TIED to the list, not compared to a number (30 Dec 2026). `<= baseline` is satisfied by any baseline
  // at or above the truth, so a doc left at 91 when the real number is 90 passes forever and the "never rises" claim
  // becomes unfalsifiable - the same defect as a cell that asserts a count instead of the thing it counts. The view
  // inventory cell beside this one already compares lists; this is that pattern for tables.
  it("uncovered-table count equals the number of tables the doc lists", () => {
    const covered = schemaTables();
    const uncovered = migrationTables().filter((t) => !covered.has(t.table)).length;
    expect(uncovered, "the doc's table list and the tree disagree about how many tables are migration-only").toBe(
      docEntries().entries.length
    );
  });
});

// Row 401: the table guard could not see a view, so production and the tree disagreed about five of them.
describe("view inventory", () => {
  const CREATE_VIEW = /create\s+(?:or\s+replace\s+)?(materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?public\.([a-z_][a-z0-9_]*)/gi;

  /** name | v or m | the last migration that defines it. */
  function migrationViews(): string[] {
    const last = new Map<string, string>();
    for (const file of fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
      for (const [, materialized, name] of stripComments(fs.readFileSync(path.join(MIGRATIONS, file), "utf8")).matchAll(CREATE_VIEW)) {
        last.set(name, `${name} | ${materialized ? "m" : "v"} | ${file}`);
      }
    }
    return [...last.values()].sort();
  }

  const listed = () =>
    (fs.readFileSync(DOC, "utf8").match(/```views\n([\s\S]*?)```/)?.[1] ?? "").split("\n").filter(Boolean).map((l) => l.split(" | "));

  it("the baseline doc lists every view that a migration defines, with its kind and its last file", () => {
    expect(listed().map(([name, kind, , file]) => `${name} | ${kind} | ${file}`).sort()).toEqual(migrationViews());
  });

  it("the production query compares against the same list", () => {
    const sql = fs.readFileSync("supabase/scripts/view-reconciliation.sql", "utf8");
    const rows = [...sql.matchAll(/^\s*\('(\w+)',\s*'([vm])',\s*(true|false),\s*'([^']+)'\)/gm)];
    expect(rows.map(([, name, kind, live, file]) => [name, kind, live === "true" ? "live" : "not applied", file])).toEqual(listed());
  });
});
