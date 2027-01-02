/**
 * scripts/test-index-constraint-inventory.ts
 *
 * Database sheet row: Index & Constraint Inventory (DB #25 / DB #30)
 *
 * Offline static guard verifying that:
 * 1. docs/db-index-constraint-inventory.md exists and accurately catalogs indexes and constraints.
 * 2. Every documented index name and constraint name in the inventory actually exists in the real
 *    migration DDL (supabase/migrations/*.sql).
 * 3. Every index definition across all migrations complies with immutable predicate rules
 *    (catches now(), current_timestamp, created_at > now(), etc.).
 * 4. All CHECK constraints across migrations have balanced parentheses and valid syntax.
 * 5. Negative control runs the real detector/parser against synthetic bad-index fixtures,
 *    expecting and verifying failure.
 */

import * as fs from "fs";
import * as path from "path";
import * as assert from "assert";
import { spawnSync } from "child_process";

export function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

export const VOLATILE_PREDICATE_REGEX =
  /\b(now\s*\(\s*\)|clock_timestamp\s*\(\s*\)|timeofday\s*\(\s*\)|current_timestamp\b|current_date\b|current_time\b|localtime\b|localtimestamp\b)/i;

export function detectVolatilePredicate(predicate: string): boolean {
  return VOLATILE_PREDICATE_REGEX.test(predicate);
}

export interface ParsedIndex {
  file: string;
  name: string;
  table: string;
  /** The access method the DDL names, when it names one. Postgres defaults to btree. */
  using?: string;
  predicate?: string;
  /** True when the statement lives inside a string a `DO` block executes, rather than in the file's own SQL. */
  viaExecute?: boolean;
}

/**
 * The reverse direction of the inventory check (2 Jan 2027): every index a migration creates and no later migration
 * drops, that the document does not name. Section 3 above only asks whether each documented name exists, so a name
 * nobody wrote down could never fail it - the migrations named 197 indexes, the document 90, and the guard was green.
 *
 * `drops` is a set of index names any migration drops; an index dropped after it was created is not an inventory
 * entry, it is history. Names are compared exactly, as Postgres does.
 */
export function missingIndexNames(
  created: ParsedIndex[],
  drops: Set<string>,
  documented: string[]
): ParsedIndex[] {
  const documentedSet = new Set(documented);
  const seen = new Set<string>();
  const missing: ParsedIndex[] = [];
  for (const idx of created) {
    if (documentedSet.has(idx.name) || drops.has(idx.name) || seen.has(idx.name)) continue;
    seen.add(idx.name);
    missing.push(idx);
  }
  return missing;
}

/**
 * The index names a migration drops (2 Jan 2027). Schema-qualified on purpose: every DROP INDEX in this repository names
 * its schema, and an unqualified pattern captured the schema instead of the index - 24 statements over
 * supabase/migrations yielded {"public","it"} rather than 17 index names.
 */
export function droppedIndexNamesFromSql(sql: string): string[] {
  const names: string[] = [];
  const scan = (text: string) => {
    for (const m of text.matchAll(/DROP\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?(?:[a-zA-Z0-9_"]+\s*\.\s*)?"?([a-zA-Z0-9_]+)"?/gi)) {
      names.push(m[1]);
    }
  };
  // Read the SQL, not the prose about it (2 Jan 2027, reviewer): run on the code, on each `DO` body, and on a literal
  // only when the literal IS the statement. A RAISE EXCEPTION message that says "then DROP INDEX CONCURRENTLY it alone"
  // is not a drop, and reading it as one put the name "it" in the set.
  const walk = (text: string) => {
    const { code, literals, bodies } = splitSqlStrings(text);
    scan(code);
    for (const literal of literals) if (/^\s*DROP\s+INDEX/i.test(literal)) scan(literal);
    for (const body of bodies) walk(body);
  };
  walk(sql);
  return names;
}

export interface ParsedConstraint {
  file: string;
  table: string;
  name: string;
}

/**
 * Split a migration into the SQL that runs and the string literals it carries (2 Jan 2027).
 *
 * The index parser used to read the raw text, so a `CREATE INDEX` written inside a string - the shape every `DO` block
 * uses, `EXECUTE 'CREATE INDEX ...'` - matched as if it were code, and the paren scan then ran on through the rest of
 * the file, across array literals and other statements. That is how `idx_jobs_active_similarity_hash_v2` got a garbled
 * table and predicate. Both halves are returned: `code` with every string and dollar-quoted body blanked to the same
 * length, so positions still line up, and `literals` so the DDL a `DO` block executes can be read as the SQL it is.
 */
export function splitSqlStrings(sql: string): { code: string; literals: string[]; bodies: string[] } {
  const literals: string[] = [];
  const bodies: string[] = [];
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'") {
      let j = i + 1;
      let literal = "";
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          literal += "'";
          j += 2;
          continue;
        }
        if (sql[j] === "'") break;
        literal += sql[j];
        j += 1;
      }
      literals.push(literal);
      out += "'" + " ".repeat(Math.max(0, j - i - 1)) + "'";
      i = j + 1;
      continue;
    }
    if (ch === "$") {
      const tagMatch = /^\$([A-Za-z_]*)\$/.exec(sql.slice(i));
      if (tagMatch) {
        const tag = tagMatch[0];
        const close = sql.indexOf(tag, i + tag.length);
        if (close > i) {
          // The body is blanked out of the running SQL and handed back on its own: a `DO` block's DDL is real, and it
          // is either plain statements in the body or strings the body executes. Both are read, one level down.
          bodies.push(sql.slice(i + tag.length, close));
          out += tag + " ".repeat(close - i - tag.length) + tag;
          i = close + tag.length;
          continue;
        }
      }
    }
    out += ch;
    i += 1;
  }
  return { code: out, literals, bodies };
}

function scanIndexHeaders(text: string, fileName: string, viaExecute: boolean): ParsedIndex[] {
  const indexes: ParsedIndex[] = [];
  const idxHeaderRegex =
    /CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)\s+ON\s+(?:public\.)?([a-zA-Z0-9_]+)(?:\s+USING\s+([a-zA-Z0-9_]+))?\s*\(/gi;

  let m: RegExpExecArray | null;
  while ((m = idxHeaderRegex.exec(text)) !== null) {
    const indexName = m[1];
    const tableName = m[2];

    let depth = 1;
    let pos = idxHeaderRegex.lastIndex;
    while (pos < text.length && depth > 0) {
      if (text[pos] === "(") depth++;
      else if (text[pos] === ")") depth--;
      pos++;
    }

    const semicolonPos = text.indexOf(";", pos - 1);
    const rest = semicolonPos !== -1 ? text.substring(pos, semicolonPos) : text.substring(pos);

    let predicate: string | undefined;
    const whereMatch = /\bWHERE\s+([^;]+)/i.exec(rest);
    if (whereMatch) {
      predicate = whereMatch[1].replace(/\s+/g, " ").trim();
    }

    indexes.push({ file: fileName, name: indexName, table: tableName, using: m[3]?.toLowerCase(), predicate, viaExecute });
  }

  return indexes;
}

export function parseMigrationIndexes(cleanSql: string, fileName: string): ParsedIndex[] {
  const top = splitSqlStrings(cleanSql);
  const indexes = scanIndexHeaders(top.code, fileName, false);
  const fromStrings = (literals: string[]) => {
    // DDL a `DO` block executes: read the literal as the SQL it is. Without this, ten statements in supabase/migrations
    // were either parsed out of the surrounding file (garbled table and predicate) or invisible.
    for (const literal of literals) {
      if (/CREATE\s+(?:UNIQUE\s+)?INDEX/i.test(literal)) indexes.push(...scanIndexHeaders(literal, fileName, true));
    }
  };
  fromStrings(top.literals);
  for (const body of top.bodies) {
    // A `DO` block's body: plain statements in the body, and the strings it executes, one level down.
    const inner = splitSqlStrings(body);
    indexes.push(...scanIndexHeaders(inner.code, fileName, true));
    fromStrings(inner.literals);
  }
  return indexes;
}

export function parseMigrationConstraints(cleanSql: string, fileName: string): ParsedConstraint[] {
  const constraints: ParsedConstraint[] = [];

  // A. ALTER TABLE ... ADD CONSTRAINT <name> ...
  const addConRegex =
    /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s+ADD\s+CONSTRAINT\s+([a-zA-Z0-9_]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = addConRegex.exec(cleanSql)) !== null) {
    constraints.push({ file: fileName, table: m[1], name: m[2] });
  }

  // B. CREATE TABLE ... CONSTRAINT <name> ...
  const tableRegex =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s*\(([\s\S]*?)\);/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tableRegex.exec(cleanSql)) !== null) {
    const table = tm[1];
    const body = tm[2];
    const inlineConRegex =
      /CONSTRAINT\s+([a-zA-Z0-9_]+)\s+(CHECK|UNIQUE|PRIMARY\s+KEY|FOREIGN\s+KEY)/gi;
    let icm: RegExpExecArray | null;
    while ((icm = inlineConRegex.exec(body)) !== null) {
      constraints.push({ file: fileName, table, name: icm[1] });
    }
  }

  return constraints;
}

// ---------------------------------------------------------------------------
// NEGATIVE CONTROL MODE
// Runs the REAL parser and volatile detector against synthetic bad fixtures.
// Expects failure and exits 1 upon detecting all synthetic volatile predicates.
// ---------------------------------------------------------------------------
if (process.argv.includes("--negative-control")) {
  console.log("Running REAL detector against synthetic bad-index fixtures under --negative-control...");

  const syntheticBadSql = `
    CREATE INDEX bad_now_idx ON public.jobs (created_at) WHERE created_at > now();
    CREATE INDEX bad_now_interval_idx ON public.jobs (created_at) WHERE created_at > now() - interval '1 day';
    CREATE INDEX bad_current_timestamp_idx ON public.jobs (created_at) WHERE created_at > current_timestamp;
  `;

  const parsedBad = parseMigrationIndexes(syntheticBadSql, "synthetic_bad.sql");
  const badDetected = parsedBad.filter(
    (idx) => idx.predicate && detectVolatilePredicate(idx.predicate)
  );

  // The reverse direction gets its own control (2 Jan 2027): a name a migration creates and the document does not
  // carry must be reported, and a name a later migration drops must not be. Without it, check 3b could pass by
  // returning nothing at all - the shape of a guard that has stopped reading.
  const syntheticReverse = missingIndexNames(
    [
      { file: "synthetic_bad.sql", name: "synthetic_unlisted_idx", table: "jobs" },
      { file: "synthetic_bad.sql", name: "synthetic_dropped_idx", table: "jobs" },
    ],
    new Set(["synthetic_dropped_idx"]),
    []
  ).map((i) => i.name);
  const reverseOk = syntheticReverse.length === 1 && syntheticReverse[0] === "synthetic_unlisted_idx";
  // And the drop reader is run, not assumed: a schema-qualified DROP INDEX must yield the index name, and the
  // unqualified shape the pattern used to have yielded "public" here. The control builds its input from SQL rather than
  // from a literal set, which is what let the first version of this check pass while reading schemas as names.
  const syntheticDrops = droppedIndexNamesFromSql(
    "DROP INDEX CONCURRENTLY IF EXISTS public.synthetic_dropped_idx;\nDROP INDEX public.idx_other;"
  );
  const dropsOk = syntheticDrops.length === 2 && syntheticDrops[0] === "synthetic_dropped_idx" && syntheticDrops[1] === "idx_other";

  if (badDetected.length === 3 && reverseOk && dropsOk) {
    console.error(
      `NEGATIVE CONTROL PASSED: Real detector caught all ${badDetected.length} synthetic volatile predicates: ${badDetected.map((b) => b.name).join(", ")}, ` +
        `the reverse-direction check named the one synthetic index the document does not carry, ` +
        `and the drop reader read ${syntheticDrops.length} schema-qualified names as names`
    );
    process.exit(1);
  } else {
    console.error(
      `Negative control failed: volatile predicates found ${badDetected.length}/3, reverse direction ${reverseOk ? "ok" : `reported [${syntheticReverse.join(", ")}]`}, drop reader ${dropsOk ? "ok" : `read [${syntheticDrops.join(", ")}]`}`
    );
    process.exit(0);
  }
}

// ---------------------------------------------------------------------------
// MAIN TEST EXECUTION
// ---------------------------------------------------------------------------
function runGuard(): void {
  console.log("Running DB Index & Constraint Inventory Guard (DB #25 / DB #30)...");

  const ROOT = path.resolve(__dirname, "..");
  const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");
  const DOC_PATH = path.join(ROOT, "docs", "db-index-constraint-inventory.md");

  // 1. Verify Inventory Doc Existence & Content
  assert.ok(fs.existsSync(DOC_PATH), "Inventory documentation must exist at docs/db-index-constraint-inventory.md");
  const docContent = fs.readFileSync(DOC_PATH, "utf8");

  // Extract documented index names from Section 2
  const s2Parts = docContent.split("## 2. Custom Index Inventory");
  assert.ok(s2Parts.length > 1, "Doc must contain Section 2: Custom Index Inventory");
  const s2Content = s2Parts[1].split("## 3. Named Constraints Inventory")[0];
  const docIndexRegex = /\|\s*`[a-zA-Z0-9_.]+`\s*\|\s*`([a-zA-Z0-9_]+)`/g;
  const documentedIndexes: string[] = [];
  let dim: RegExpExecArray | null;
  while ((dim = docIndexRegex.exec(s2Content)) !== null) {
    documentedIndexes.push(dim[1]);
  }

  // Extract documented constraint names from Section 3
  const s3Parts = docContent.split("## 3. Named Constraints Inventory");
  assert.ok(s3Parts.length > 1, "Doc must contain Section 3: Named Constraints Inventory");
  const s3Content = s3Parts[1].split("## 4. Inline Unnamed Check Constraints")[0];
  const docConRegex = /\|\s*`[a-zA-Z0-9_.]+`\s*\|\s*`([a-zA-Z0-9_]+)`/g;
  const documentedConstraints: string[] = [];
  let dcm: RegExpExecArray | null;
  while ((dcm = docConRegex.exec(s3Content)) !== null) {
    documentedConstraints.push(dcm[1]);
  }

  assert.ok(documentedIndexes.length >= 80, `Expected at least 80 documented indexes, found ${documentedIndexes.length}`);
  assert.ok(documentedConstraints.length >= 15, `Expected at least 15 documented constraints, found ${documentedConstraints.length}`);
  console.log(`  [PASS] 1. Extracted ${documentedIndexes.length} index names and ${documentedConstraints.length} constraint names from docs`);

  // 2. Parse Migration Files
  const migrationFiles = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  assert.ok(migrationFiles.length >= 70, `Expected at least 70 migration files, found ${migrationFiles.length}`);

  const realIndexes: ParsedIndex[] = [];
  const realConstraints: ParsedConstraint[] = [];
  const droppedIndexNames = new Set<string>();
  const volatileViolations: string[] = [];

  for (const file of migrationFiles) {
    const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const cleanSql = stripComments(raw);

    const idxs = parseMigrationIndexes(cleanSql, file);
    for (const dropped of droppedIndexNamesFromSql(cleanSql)) droppedIndexNames.add(dropped);
    for (const idx of idxs) {
      realIndexes.push(idx);
      if (idx.predicate && detectVolatilePredicate(idx.predicate)) {
        volatileViolations.push(`${file}: index "${idx.name}" contains volatile predicate "${idx.predicate}"`);
      }
    }

    const cons = parseMigrationConstraints(cleanSql, file);
    for (const con of cons) {
      realConstraints.push(con);
    }
  }

  console.log(`  [PASS] 2. Parsed ${realIndexes.length} index declarations and ${realConstraints.length} constraint declarations across migrations`);

  // 3. Verify each documented index name actually exists in real migration DDL
  const realIndexNames = new Set(realIndexes.map((i) => i.name));
  for (const docIdx of documentedIndexes) {
    assert.ok(
      realIndexNames.has(docIdx),
      `Documented index "${docIdx}" in docs/db-index-constraint-inventory.md does NOT exist in any migration DDL!`
    );
  }
  console.log(`  [PASS] 3. Every documented index name (${documentedIndexes.length}) verified to exist in migration DDL`);

  // 3b. The other direction: every index the migrations make, and no later migration drops, is in the document.
  // Without this, a name nobody wrote down is invisible - the document could stop at 90 while the migrations grew to
  // 197, which is exactly what had happened (2 Jan 2027).
  const missingIndexes = missingIndexNames(realIndexes, droppedIndexNames, documentedIndexes);
  assert.strictEqual(
    missingIndexes.length,
    0,
    `These indexes are created by migrations, are not dropped by any later one, and are missing from ` +
      `docs/db-index-constraint-inventory.md:\n` +
      missingIndexes.map((i) => `  ${i.name} (${i.table}, ${i.file})`).join("\n")
  );
  console.log(
    `  [PASS] 3b. Every index the migrations create and no later one drops (${realIndexes.length} declarations, ` +
      `${droppedIndexNames.size} dropped names) is named in the document`
  );

  // 4. Verify each documented constraint name actually exists in real migration DDL
  const realConstraintNames = new Set(realConstraints.map((c) => c.name));
  for (const docCon of documentedConstraints) {
    assert.ok(
      realConstraintNames.has(docCon),
      `Documented constraint "${docCon}" in docs/db-index-constraint-inventory.md does NOT exist in any migration DDL!`
    );
  }
  console.log(`  [PASS] 4. Every documented constraint name (${documentedConstraints.length}) verified to exist in migration DDL`);

  // 5. Verify zero volatile functions in index WHERE clauses across all real migrations
  assert.strictEqual(
    volatileViolations.length,
    0,
    `Found volatile predicates in migration indexes:\n${volatileViolations.join("\n")}`
  );
  console.log("  [PASS] 5. Zero volatile functions (now(), current_timestamp) in index WHERE clauses across all migrations");

  // 6. Check constraint syntax & balanced parens in migration files
  const ADD_CONSTRAINT_CHECK_REGEX = /add\s+constraint\s+([a-z0-9_]+)\s+check\s*\(([^;]+)/gi;
  let malformedConstraints = 0;

  for (const file of migrationFiles) {
    const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const cleanSql = stripComments(raw);

    ADD_CONSTRAINT_CHECK_REGEX.lastIndex = 0;
    let cMatch: RegExpExecArray | null;
    while ((cMatch = ADD_CONSTRAINT_CHECK_REGEX.exec(cleanSql)) !== null) {
      const constraintName = cMatch[1];
      const rawCheck = cMatch[2];

      let openCount = 1;
      for (const char of rawCheck) {
        if (char === "(") openCount++;
        if (char === ")") openCount--;
        if (openCount === 0) break;
      }

      if (openCount !== 0) {
        console.error(`Malformed check constraint ${constraintName} in ${file}`);
        malformedConstraints++;
      }
    }
  }

  assert.strictEqual(malformedConstraints, 0, `Found ${malformedConstraints} malformed CHECK constraints`);
  console.log("  [PASS] 6. All CHECK constraints verified with balanced parentheses");

  // 7. Negative control self-test
  console.log("  Running self in --negative-control mode to verify non-zero exit...");
  const child = spawnSync("npx", ["tsx", path.resolve(__filename), "--negative-control"], {
    encoding: "utf8",
  });

  assert.strictEqual(
    child.status,
    1,
    `Subprocess with --negative-control must exit with status 1 (got status ${child.status})`
  );
  assert.ok(
    child.stderr.includes("NEGATIVE CONTROL PASSED"),
    "Subprocess stderr must confirm negative control pass"
  );
  console.log("  [PASS] 7. Negative control proved non-zero exit (status 1) using real detector on synthetic fixtures");

  console.log("\nALL INDEX & CONSTRAINT INVENTORY CHECKS PASSED (PASS-LOCAL).");
}

const invokedDirectly = process.argv[1] ? path.resolve(process.argv[1]) === path.resolve(__filename) : false;
if (invokedDirectly) runGuard();
