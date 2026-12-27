/**
 * Table-drift check for public.job_fetch_evidence (the ingest evidence table).
 *
 * The table shipped live on 1 Dec 2026 as a proposal file only; supabase/migrations gained it on
 * 22 Dec 2026 (20261222a_job_fetch_evidence.sql). Nothing in CI can reach the live database, so the
 * shape it must match is pinned below, read back from production on 2026-12-22 through
 * information_schema.columns, pg_constraint, pg_indexes and pg_class.relrowsecurity.
 *
 * What this catches: a migration edited without re-reading the live table (the pin fails), a column
 * renamed or retyped in the DDL, a CHECK constraint quietly dropped, the RPC writing a column the
 * table does not have, and the table losing its RLS/privilege posture. When the live table really
 * changes, re-read it, update LIVE_* below and the migration together, and date the change here.
 *
 * Run: npx tsx scripts/test-job-fetch-evidence-schema.ts
 */
import * as fs from "fs";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const MIGRATION = "supabase/migrations/20261222a_job_fetch_evidence.sql";
const PINNED_ON = "2026-12-22";

/** Live shape, read 2026-12-22. [name, normalised type, nullable, has default] */
const LIVE_COLUMNS: ReadonlyArray<readonly [string, string, boolean, boolean]> = [
  ["id", "uuid", false, true],
  ["version", "text", false, false],
  ["source", "text", false, false],
  ["board", "text", false, false],
  ["pipeline", "text", false, false],
  ["schema_mapping_version", "text", false, false],
  ["started_at", "timestamptz", false, false],
  ["finished_at", "timestamptz", false, false],
  ["pages", "jsonb", false, false],
  ["reported_total", "integer", true, false],
  ["mapped_jobs", "integer", false, false],
  ["complete", "boolean", false, false],
  ["completeness_reason", "text", false, false],
  ["created_at", "timestamptz", false, true],
];

/** Live CHECK expressions, verbatim from pg_get_constraintdef on 2026-12-22. */
const LIVE_CHECKS: readonly string[] = [
  "CHECK ((finished_at >= started_at))",
  "CHECK (((char_length(board) >= 1) AND (char_length(board) <= 200)))",
  "CHECK (((char_length(completeness_reason) >= 1) AND (char_length(completeness_reason) <= 100)))",
  "CHECK ((mapped_jobs >= 0))",
  "CHECK ((jsonb_typeof(pages) = 'array'::text))",
  "CHECK ((pipeline = ANY (ARRAY['ts'::text, 'python'::text])))",
  "CHECK (((reported_total IS NULL) OR (reported_total >= 0)))",
  "CHECK (((char_length(schema_mapping_version) >= 1) AND (char_length(schema_mapping_version) <= 64)))",
  "CHECK (((char_length(source) >= 1) AND (char_length(source) <= 200)))",
  "CHECK (((char_length(version) >= 1) AND (char_length(version) <= 64)))",
];

const LIVE_INDEX = "(source, board, finished_at desc)";

const TYPES: Record<string, string> = {
  timestamptz: "timestamptz",
  "timestamp with time zone": "timestamptz",
  text: "text",
  uuid: "uuid",
  jsonb: "jsonb",
  integer: "integer",
  int4: "integer",
  boolean: "boolean",
  bool: "boolean",
};

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

/** Splits on commas that are not inside parentheses or single quotes. */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") quote = !quote;
    if (!quote && ch === "(") depth++;
    if (!quote && ch === ")") depth--;
    if (!quote && ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

export type ParsedColumn = { name: string; type: string; nullable: boolean; hasDefault: boolean };

/** Parses the CREATE TABLE body for one table out of a migration. */
export function parseTable(sql: string, table: string): { columns: ParsedColumn[]; checks: string[] } {
  const body = stripComments(sql);
  const start = body.search(new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?public\\.${table}\\s*\\(`, "i"));
  if (start < 0) return { columns: [], checks: [] };
  const open = body.indexOf("(", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < body.length; i++) {
    if (body[i] === "(") depth++;
    else if (body[i] === ")") { depth--; if (depth === 0) { end = i; break; } }
  }
  const inner = body.slice(open + 1, end);
  const columns: ParsedColumn[] = [];
  const checks: string[] = [];
  for (const raw of splitTopLevel(inner)) {
    const def = raw.trim().replace(/\s+/g, " ");
    if (!def) continue;
    if (/^CHECK\s*\(/i.test(def)) { checks.push(def); continue; }
    if (/^(CONSTRAINT|PRIMARY|UNIQUE|FOREIGN)\b/i.test(def)) continue;
    const m = def.match(/^([a-z_][a-z0-9_]*)\s+([a-z ]+?)(?=\s+(?:NOT NULL|DEFAULT|CHECK|PRIMARY|REFERENCES|UNIQUE)|$)(.*)$/i);
    if (!m) continue;
    const [, name, rawType, rest] = m;
    const type = TYPES[rawType.trim().toLowerCase()] ?? rawType.trim().toLowerCase();
    columns.push({
      name,
      type,
      nullable: !/NOT NULL/i.test(rest) && !/PRIMARY\s+KEY/i.test(rest), // PRIMARY KEY implies NOT NULL in Postgres
      hasDefault: /DEFAULT/i.test(rest),
    });
    const c = rest.match(/CHECK\s*\(.*\)/i);
    if (c) checks.push(c[0].trim());
  }
  return { columns, checks };
}

/**
 * Canonical form for comparing a written CHECK with pg_get_constraintdef's rendering of the same rule.
 * Postgres rewrites BETWEEN into two comparisons, IN into = ANY(ARRAY[...]), adds ::type casts and
 * re-parenthesises; so: expand BETWEEN, expand IN, drop casts, then drop parens and whitespace. Dropping
 * parens is lossy in principle and fine here - the rule still fails if a constraint is dropped, renamed,
 * retyped or has its bounds changed.
 */
function normaliseCheck(c: string): string {
  return c
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/(char_length\(\w+\))\s+between\s+(-?\d+)\s+and\s+(-?\d+)/g, "$1 >= $2 and $1 <= $3")
    .replace(/(\b\w+)\s+in\s*\(([^()]*)\)/g, "$1 = any (array[$2])")
    .replace(/::[a-z_ ]+/g, "")
    .replace(/[()\s]/g, "");
}

// ---------------------------------------------------------------- migration present and idempotent
check("migration file exists", fs.existsSync(MIGRATION));
if (!fs.existsSync(MIGRATION)) {
  console.log(`\n[PASS-LOCAL] ${passed} schema-drift checks passed; ${failed} FAILED\n`);
  process.exit(1);
}
const sql = fs.readFileSync(MIGRATION, "utf8");
const executable = stripComments(sql);

check("table is created only if it is missing (re-runnable on the live database)",
  /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+public\.job_fetch_evidence/i.test(executable));
check("index is created only if it is missing",
  /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+job_fetch_evidence_board_recent_idx/i.test(executable));
check("the write path is CREATE OR REPLACE (re-runnable)",
  /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.record_job_fetch_evidence/i.test(executable));

// ---------------------------------------------------------------- columns match the live pin
const { columns, checks } = parseTable(sql, "job_fetch_evidence");
check("parser found the table's columns", columns.length > 0);
check(`column count matches the live table (${LIVE_COLUMNS.length})`, columns.length === LIVE_COLUMNS.length);
check("column order and names match the live table",
  columns.map((c) => c.name).join(",") === LIVE_COLUMNS.map((c) => c[0]).join(","));

for (const [name, type, nullable, hasDefault] of LIVE_COLUMNS) {
  const got = columns.find((c) => c.name === name);
  check(`column ${name} matches live (${type}, ${nullable ? "nullable" : "not null"}${hasDefault ? ", default" : ""})`,
    !!got && got.type === type && got.nullable === nullable && got.hasDefault === hasDefault);
}

// ---------------------------------------------------------------- constraints match the live pin
const parsedChecks = new Set(checks.map(normaliseCheck));
for (const live of LIVE_CHECKS) {
  check(`constraint present: ${live}`, parsedChecks.has(normaliseCheck(live)));
}
check(`no CHECK constraint in the migration is absent from the live table (${checks.length} found)`,
  checks.length === LIVE_CHECKS.length);

// ---------------------------------------------------------------- index, RLS, privileges, RPC
check(`index matches live ${LIVE_INDEX}`,
  new RegExp(`job_fetch_evidence_board_recent_idx[\\s\\S]{0,80}\\(\\s*source\\s*,\\s*board\\s*,\\s*finished_at\\s+DESC\\s*\\)`, "i").test(executable));
check("RLS is enabled", /ALTER\s+TABLE\s+public\.job_fetch_evidence\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/i.test(executable));
check("PUBLIC, anon and authenticated are revoked",
  /REVOKE\s+ALL\s+ON\s+public\.job_fetch_evidence\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i.test(executable));
check("service_role keeps SELECT", /GRANT\s+SELECT\s+ON\s+public\.job_fetch_evidence\s+TO\s+service_role/i.test(executable));
check("no policy is created (RLS with no policies is the posture)",
  !/CREATE\s+POLICY/i.test(executable));
check("the RPC is SECURITY DEFINER with a pinned search_path",
  /SECURITY\s+DEFINER/i.test(executable) && /SET\s+search_path\s*=\s*public/i.test(executable));
check("EXECUTE on the RPC is revoked from PUBLIC/anon/authenticated and granted only to service_role",
  /REVOKE\s+EXECUTE\s+ON\s+FUNCTION\s+public\.record_job_fetch_evidence\(jsonb\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*authenticated/i.test(executable) &&
    /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.record_job_fetch_evidence\(jsonb\)\s+TO\s+service_role/i.test(executable));

const insertList = executable.match(/INSERT\s+INTO\s+public\.job_fetch_evidence\s*\(([\s\S]*?)\)\s*VALUES/i);
const written = insertList ? insertList[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
check("the RPC's INSERT names columns", written.length > 0);
const columnNames = new Set(columns.map((c) => c.name));
const unknown = written.filter((c) => !columnNames.has(c));
check(`every column the RPC writes exists on the table (unknown: ${unknown.join(", ") || "none"})`, unknown.length === 0);
check("the RPC leaves id and created_at to their defaults",
  !written.includes("id") && !written.includes("created_at"));

// ---------------------------------------------------------------- the proposal file still points here
const PROPOSAL = "docs/proposed/executable/20261201d_job_fetch_evidence.sql";
if (fs.existsSync(PROPOSAL)) {
  const proposal = fs.readFileSync(PROPOSAL, "utf8");
  const p = parseTable(proposal, "job_fetch_evidence");
  check("the proposal file and the migration define the same columns (no drift between the two copies)",
    p.columns.map((c) => `${c.name}:${c.type}:${c.nullable}`).join(",") ===
      columns.map((c) => `${c.name}:${c.type}:${c.nullable}`).join(","));
}

console.log(`\n[PINNED ${PINNED_ON}] live-shape pin: ${LIVE_COLUMNS.length} columns, ${LIVE_CHECKS.length} CHECKs, 1 index`);
console.log(`\n[PASS-LOCAL] ${passed} schema-drift checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
if (failed > 0) process.exit(1);
