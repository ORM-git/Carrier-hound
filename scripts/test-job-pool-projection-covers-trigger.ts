/**
 * The drift guard for public.job_pool.
 *
 * The failure this exists to stop is the one this codebase already has twice: a filter list that was not updated when
 * a column was added, and a pick that never travelled. Here the two lists that must agree are the table's column list
 * and the trigger's copy list. If a column is added to one and not the other, the narrow row silently stops tracking
 * that column - no error, no failed write, just a copy that is quietly stale from that deploy onward.
 *
 * What it asserts, reading the two migration files as text:
 *   1. The trigger INSERTs exactly the table's columns.
 *   2. The trigger's ON CONFLICT UPDATE sets every column except job_id.
 *   3. The trigger's UPDATE OF list names every copied column that lives on jobs, plus every gate column (`status`,
 *      `is_active`) - the columns whose change decides whether the row exists at all.
 *   4. The trigger BODY actually deletes on each gate column. `UPDATE OF` only decides when the trigger fires; the IF
 *      decides whether the row is removed. Without this, deleting the is_active branch leaves every other assertion
 *      green while a deactivated job stays a candidate forever.
 *
 * A cell that passes either way is not evidence: remove a column from the trigger's INSERT list and this must fail.
 *
 * What a text guard cannot do: it can be satisfied by a commented-out statement, because the text is still there. That
 * is inherent to matching text, so comments are stripped before any assertion (stripSqlComments) and the branch
 * patterns require the surrounding control structure, not just the statement. The residual is a statement hidden
 * inside a string literal or a nested $$ body, which no text guard of this shape can see.
 *
 * Run: npx tsx scripts/test-job-pool-projection-covers-trigger.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname ?? process.cwd(), "..");
const TABLE_FILE = join(ROOT, "supabase/migrations/20261225d_jobs_pool_projection.sql");
const TRIGGER_FILE = join(ROOT, "supabase/migrations/20261225e_jobs_pool_sync_trigger.sql");

/** Columns the trigger never copies because they are not columns of `jobs` or are set by the trigger itself. */
const NOT_COPIED = new Set(["job_id", "place_key", "pool_updated_at"]);

function between(text: string, start: RegExp, end: RegExp, label: string): string {
  const s = text.search(start);
  if (s < 0) throw new Error(`could not find ${label} start`);
  const rest = text.slice(s);
  const m = rest.match(start);
  const offset = s + (m ? m[0].length : 0);
  const after = text.slice(offset);
  const e = after.search(end);
  if (e < 0) throw new Error(`could not find ${label} end`);
  return after.slice(0, e);
}

/**
 * Strip SQL comments before any text assertion.
 *
 * A text guard can be satisfied by a commented-out statement, because the text is still there - that is inherent to
 * matching text. Stripping line and block comments first closes the common case; it does not close a statement hidden
 * inside a string literal or a nested $$ body, which is why the branch patterns below require the surrounding control
 * structure and not just the statement.
 */
function stripSqlComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, "");
}

function tableColumns(sql: string): string[] {
  const body = between(
    sql,
    /CREATE TABLE IF NOT EXISTS public\.job_pool \(/,
    /\n\);/,
    "CREATE TABLE",
  );
  return body
    .split("\n")
    .map((line) => line.replace(/--.*$/, "").trim())
    .filter((line) => line.length > 0 && !line.startsWith("--"))
    .map((line) => line.split(/\s+/)[0])
    .filter((name) => /^[a-z_][a-z0-9_]*$/.test(name));
}

function insertColumns(sql: string): string[] {
  const body = between(sql, /INSERT INTO public\.job_pool \(/, /\) VALUES/, "trigger INSERT list");
  return body
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s));
}

function updateSetColumns(sql: string): string[] {
  const body = between(sql, /ON CONFLICT \(job_id\) DO UPDATE SET/, /;/, "ON CONFLICT UPDATE");
  return body
    .split("\n")
    .map((line) => line.replace(/--.*$/, "").trim())
    .map((line) => {
      const m = line.match(/^([a-z_][a-z0-9_]*)\s*=/);
      return m ? m[1] : "";
    })
    .filter(Boolean);
}

function updateOfColumns(sql: string): string[] {
  const body = between(sql, /AFTER INSERT OR UPDATE OF/, /OR DELETE/, "UPDATE OF list");
  return body
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter((s) => /^[a-z_][a-z0-9_]*$/.test(s));
}

const tableSql = stripSqlComments(readFileSync(TABLE_FILE, "utf8"));
const triggerSql = stripSqlComments(readFileSync(TRIGGER_FILE, "utf8"));

const table = tableColumns(tableSql);
const inserted = insertColumns(triggerSql);
const updated = updateSetColumns(triggerSql);
const updateOf = updateOfColumns(triggerSql);

const failures: string[] = [];

const missingFromInsert = table.filter((c) => !inserted.includes(c));
const extraInInsert = inserted.filter((c) => !table.includes(c));
if (missingFromInsert.length) failures.push(`table column(s) the trigger does not INSERT: ${missingFromInsert.join(", ")}`);
if (extraInInsert.length) failures.push(`trigger INSERTs column(s) the table does not have: ${extraInInsert.join(", ")}`);

const expectedUpdated = table.filter((c) => c !== "job_id");
const missingFromUpdate = expectedUpdated.filter((c) => !updated.includes(c));
const extraInUpdate = updated.filter((c) => !expectedUpdated.includes(c));
if (missingFromUpdate.length) failures.push(`table column(s) the ON CONFLICT UPDATE does not set: ${missingFromUpdate.join(", ")}`);
if (extraInUpdate.length) failures.push(`ON CONFLICT UPDATE sets column(s) that are not table columns: ${extraInUpdate.join(", ")}`);

// The columns whose change decides whether the narrow row EXISTS, not just what it says. They are not columns of
// job_pool, so the table/trigger comparison above cannot see them - and that is precisely how a guard misses the one
// case that matters: a write that clears is_active alone would leave a candidate the read cannot hydrate. Named here
// so removing either from the UPDATE OF list goes red.
const GATE_COLUMNS = ["status", "is_active"];

const mustTriggerOn = [...table.filter((c) => !NOT_COPIED.has(c)), ...GATE_COLUMNS];
const missingFromUpdateOf = mustTriggerOn.filter((c) => !updateOf.includes(c));
if (missingFromUpdateOf.length) {
  failures.push(`UPDATE OF list is missing: ${missingFromUpdateOf.join(", ")} - a change to that column would not refresh the narrow row`);
}

// The body's own delete condition. UPDATE OF says when the trigger fires; the IF says what it does, and a row that is
// never deleted is a candidate the read cannot hydrate - the failure is silent, so it has to be asserted.
const body = between(triggerSql, /AS \$\$/, /\$\$;/, "trigger function body");
if (!/DELETE\s+FROM\s+public\.job_pool/i.test(body)) {
  failures.push("trigger body has no DELETE FROM public.job_pool - a row that stops being a candidate would never leave the table");
}
// The branch has to DELETE, not merely name the condition: `UPDATE OF` says when the trigger fires and the IF says
// what it checks, but the row only leaves if a DELETE sits inside that branch. Removing just the DELETE leaves every
// other assertion green and the row is never removed - silent, so asserted here.
//
// ONE gate branch, because the SQL has one: `IF NEW.status IS DISTINCT FROM 'active' OR NEW.is_active IS FALSE THEN
// DELETE ... END IF`. Two patterns over one span would give a failure message naming a structure the file does not
// have, so this is a single pattern that requires BOTH conditions and the DELETE inside the same IF.
const GATE_BRANCH =
  /IF\s+NEW\.status\s+IS\s+DISTINCT\s+FROM\s+'active'[\s\S]{0,200}?OR\s+NEW\.is_active\s+IS\s+FALSE[\s\S]{0,200}?THEN[\s\S]{0,400}?DELETE\s+FROM\s+public\.job_pool[\s\S]{0,400}?END\s+IF/i;

if (!GATE_BRANCH.test(body)) {
  failures.push(
    "trigger body's gate branch (IF NEW.status IS DISTINCT FROM 'active' OR NEW.is_active IS FALSE ... THEN) does not DELETE from public.job_pool - a row that stops being a candidate would never leave the table",
  );
}

// The DELETE path is its own branch and needs its own assertion: a deleted job row has to take its narrow row with it,
// keyed on OLD.id. Without this, removing that statement leaves orphans in job_pool and every other assertion stays
// green, because the gate branch above still satisfies the generic DELETE check.
const DELETE_PATH =
  /IF\s+TG_OP\s*=\s*'DELETE'\s+THEN[\s\S]{0,300}?DELETE\s+FROM\s+public\.job_pool\s+WHERE\s+job_id\s*=\s*OLD\.id[\s\S]{0,200}?END\s+IF/i;

if (!DELETE_PATH.test(body)) {
  failures.push(
    "trigger body's TG_OP = 'DELETE' branch does not delete from public.job_pool WHERE job_id = OLD.id - a deleted job would leave an orphan narrow row",
  );
}

if (table.length === 0) failures.push("parsed no columns from the table - the parser, not the migration, is broken");
if (inserted.length === 0) failures.push("parsed no columns from the trigger INSERT - the parser, not the migration, is broken");

if (failures.length) {
  console.error("job_pool projection/trigger drift:");
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

console.log(
  `ok: ${table.length} table columns, ${inserted.length} inserted, ${updated.length} updated, ${updateOf.length} in UPDATE OF`,
);
