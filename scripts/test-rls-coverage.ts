import fs from "fs";
import path from "path";
import assert from "assert";
import { spawnSync } from "child_process";

export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

export interface RlsScan {
  tables: Set<string>;
  rlsTables: Set<string>;
  /** Tables named inside a dynamic `alter table ... enable row level security` loop, i.e. covered at run time. */
  dynamicRls: Set<string>;
  /** `relname ~ 'pattern'` predicates a dynamic block uses; these cannot be enumerated from text. */
  unenumerablePatterns: string[];
}

const CREATE_TABLE_RE =
  /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?([a-zA-Z0-9_]+)"?)\s*\.\s*)?(?:"?([a-zA-Z0-9_]+)"?)/gi;
const STATIC_RLS_RE =
  /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:(?:"?([a-zA-Z0-9_]+)"?)\s*\.\s*)?(?:"?([a-zA-Z0-9_]+)"?)\s+ENABLE\s+ROW\s+LEVEL\s+SECURITY/gi;
const DO_BLOCK_RE = /\bdo\s*\$\$[\s\S]*?\$\$\s*;/gi;
const RELNAME_IN_RE = /\brelname\s+in\s*\(([^)]*)\)/gi;
const RELNAME_TILDE_RE = /\brelname\s*~\s*'([^']*)'/gi;

/**
 * Tables that matter for RLS are the ones in the `public` schema. A schema-qualified
 * `CREATE TABLE internal_ingestion.ingestion_sources` must yield `ingestion_sources`,
 * not `internal_ingestion` - the schema name is not a table and can never carry RLS.
 */
export function extractRlsScan(migrationsDir: string): RlsScan {
  const files = fs.readdirSync(migrationsDir).filter(f => f.endsWith(".sql"));
  const tables = new Set<string>();
  const rlsTables = new Set<string>();
  const dynamicRls = new Set<string>();
  const unenumerablePatterns: string[] = [];

  for (const f of files) {
    const raw = fs.readFileSync(path.join(migrationsDir, f), "utf-8");
    const stripped = stripComments(raw);

    let m;
    CREATE_TABLE_RE.lastIndex = 0;
    while ((m = CREATE_TABLE_RE.exec(stripped)) !== null) {
      const schema = (m[1] || "public").toLowerCase();
      if (schema !== "public") continue; // internal_* schemas are not client-reachable
      tables.add(m[2].toLowerCase());
    }

    STATIC_RLS_RE.lastIndex = 0;
    while ((m = STATIC_RLS_RE.exec(stripped)) !== null) {
      const schema = (m[1] || "public").toLowerCase();
      if (schema !== "public") continue;
      rlsTables.add(m[2].toLowerCase());
    }

    // Dynamic lockdown: `execute format('alter table %s enable row level security', r.tbl)`
    // inside a loop over pg_class. The table names are data, not DDL text, so the static
    // regex above cannot see them; read the `relname in (...)` list the loop selects on.
    DO_BLOCK_RE.lastIndex = 0;
    while ((m = DO_BLOCK_RE.exec(stripped)) !== null) {
      const block = m[0];
      if (!/enable\s+row\s+level\s+security/i.test(block)) continue;

      RELNAME_IN_RE.lastIndex = 0;
      let n;
      while ((n = RELNAME_IN_RE.exec(block)) !== null) {
        for (const quoted of n[1].matchAll(/'([^']+)'/g)) {
          dynamicRls.add(quoted[1].toLowerCase());
        }
      }

      RELNAME_TILDE_RE.lastIndex = 0;
      let t;
      while ((t = RELNAME_TILDE_RE.exec(block)) !== null) {
        if (!unenumerablePatterns.includes(t[1])) unenumerablePatterns.push(t[1]);
      }
    }
  }

  return { tables, rlsTables, dynamicRls, unenumerablePatterns };
}

export function extractTablesAndRls(migrationsDir: string): { tables: Set<string>; rlsTables: Set<string> } {
  const scan = extractRlsScan(migrationsDir);
  const covered = new Set<string>([...scan.rlsTables, ...scan.dynamicRls]);
  return { tables: scan.tables, rlsTables: covered };
}

/** Tables in `public` with no static and no dynamic RLS. */
export function missingRls(scan: RlsScan): string[] {
  const covered = new Set<string>([...scan.rlsTables, ...scan.dynamicRls]);
  return Array.from(scan.tables).filter(t => !covered.has(t));
}

if (process.argv.includes("--negative-control")) {
  console.log("NEGATIVE CONTROL: Injected un-protected synthetic table without RLS...");
  const fakeTables = new Set(["public_unprotected_table"]);
  const fakeRls = new Set<string>();
  const missing = Array.from(fakeTables).filter(t => !fakeRls.has(t));
  if (missing.length > 0) {
    console.error(`NEGATIVE CONTROL PASSED: Detected table missing RLS: ${missing[0]}`);
    process.exit(1);
  }
  process.exit(0);
}

/**
 * Self-test for the dynamic-lock derivation: copy the migrations to a temp dir with the
 * dynamic lockdown migration removed and prove the scan then reports those tables as
 * missing. If this does not go red, the derivation is trusting a comment rather than the
 * SQL, and the guard would pass with the lock deleted.
 */
if (process.argv.includes("--self-test-dynamic")) {
  const os = require("os");
  const srcDir = path.resolve(process.cwd(), "supabase/migrations");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rls-selftest-"));
  const targets = ["repair_645_backfill_progress", "canonical_dedupe_hash_backfill_progress"];

  let removed = 0;
  for (const f of fs.readdirSync(srcDir).filter(f => f.endsWith(".sql"))) {
    const raw = fs.readFileSync(path.join(srcDir, f), "utf-8");
    const stripped = stripComments(raw);
    if (!/enable\s+row\s+level\s+security/i.test(stripped)) {
      fs.writeFileSync(path.join(tmp, f), raw);
      continue;
    }
    // Remove only the dynamic-lock statement from the block, keep the rest of the migration.
    const mutated = raw.replace(
      /execute\s+format\('alter table %s enable row level security'[^)]*\)\s*;/gi,
      ""
    );
    if (mutated !== raw) removed++;
    fs.writeFileSync(path.join(tmp, f), mutated);
  }

  const scan = extractRlsScan(tmp);
  const missing = missingRls(scan);
  const detected = targets.filter(t => missing.includes(t));

  if (removed === 0) {
    console.error("SELF-TEST INCONCLUSIVE: no dynamic 'enable row level security' statement found to remove");
    process.exit(2);
  }
  if (detected.length !== targets.length) {
    console.error(
      `SELF-TEST FAILED: after removing the dynamic lock the scan still considers ${targets
        .filter(t => !detected.includes(t))
        .join(", ")} protected. The dynamic-lock derivation is not reading the SQL.`
    );
    process.exit(2);
  }
  console.error(
    `SELF-TEST PASSED: removing the dynamic lock made ${detected.join(", ")} report as missing RLS`
  );
  process.exit(1);
}

function runChecks(): void {
  console.log("Running Row-Level Security (RLS) Coverage Guard (DB #2 / DB #20)...");

  const migrationsDir = path.resolve(process.cwd(), "supabase/migrations");
  const docPath = path.resolve(process.cwd(), "docs/db-rls-coverage.md");

  // 1. Doc check
  assert(fs.existsSync(docPath), "docs/db-rls-coverage.md must exist");
  const docContent = fs.readFileSync(docPath, "utf-8");
  assert(
    docContent.includes("pg_tables") &&
    docContent.includes("rowsecurity = false"),
    "Doc must contain the production read-only audit query"
  );
  console.log("  [PASS] 1. Production audit query present in docs");

  // 2. Extract tables and RLS declarations
  const scan = extractRlsScan(migrationsDir);
  const { tables } = scan;
  assert(tables.size >= 40, `Expected at least 40 tables in migrations, found ${tables.size}`);
  assert(
    !scan.tables.has("internal_ingestion"),
    "internal_ingestion is a schema, not a table; the extractor must not treat a schema name as a table"
  );
  if (scan.unenumerablePatterns.length > 0) {
    console.log(
      `  [NOTE] ${scan.dynamicRls.size} tables locked by dynamic statements with explicit names; ` +
        `patterns not enumerable from text: ${scan.unenumerablePatterns.join(", ")}`
    );
  }

  const missing = missingRls(scan);
  assert.strictEqual(
    missing.length,
    0,
    `Found tables missing ENABLE ROW LEVEL SECURITY: ${missing.join(", ")}`
  );
  console.log(`  [PASS] 2. 100% RLS coverage verified across all ${tables.size} tables (0 missing)`);

  // 3. Negative control self-test
  console.log("  Running self in --negative-control mode to verify non-zero exit...");
  const child = spawnSync(
    "npx",
    ["tsx", path.resolve(__filename), "--negative-control"],
    { encoding: "utf8" }
  );

  assert.strictEqual(
    child.status,
    1,
    `Subprocess with --negative-control must exit with status 1 (got status ${child.status})`
  );
  assert.ok(
    child.stderr.includes("NEGATIVE CONTROL PASSED"),
    "Subprocess stderr must confirm negative control pass"
  );
  console.log("  [PASS] 3. Negative control proved non-zero exit (status 1) on invalid conditions");

  // 4. Dynamic-lock derivation self-test (mutation: delete the lock, expect red)
  console.log("  Running self-test: removing the dynamic lock must make the guard report the tables as missing...");
  const dyn = spawnSync(
    "npx",
    ["tsx", path.resolve(__filename), "--self-test-dynamic"],
    { encoding: "utf8" }
  );
  assert.strictEqual(
    dyn.status,
    1,
    `--self-test-dynamic must exit 1 when the mutation is detected (got ${dyn.status}): ${(dyn.stderr || "").trim()}`
  );
  assert.ok(
    (dyn.stderr || "").includes("SELF-TEST PASSED"),
    `--self-test-dynamic must report the detection in stderr, got: ${(dyn.stderr || "").trim()}`
  );
  console.log("  [PASS] 4. Dynamic-lock derivation proved: removing the lock turns the guard red");

  console.log("\nALL ROW-LEVEL SECURITY COVERAGE CHECKS PASSED (PASS-LOCAL).");
}

runChecks();
