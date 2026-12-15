/**
 * Schema Dump Generator and Freshness Checker (Database sheet: Schema dump freshness).
 *
 * Compiles the consolidated repository schema representation from all migration files
 * in supabase/migrations/ and provides verification utilities for CI checks.
 */

import * as fs from "fs";
import * as path from "path";

export const DEFAULT_MIGRATIONS_DIR = path.resolve("supabase/migrations");
export const DEFAULT_SCHEMA_DUMP_PATH = path.resolve("supabase/schema.generated.sql");
export const DEFAULT_BASELINE_PATH = path.resolve("supabase/baseline-missing-objects.sql");

/**
 * Objects that exist in the production database and in no migration in this repository. They were created by hand
 * in the Supabase dashboard, so no amount of regenerating the dump will produce them: they are recorded in
 * supabase/baseline-missing-objects.sql, which is a record and must never be run.
 *
 * The list is three, not five, and the difference is evidence rather than a judgement: information_schema.tables
 * in the production project returns jobs, job_locations and radar_aggregate_cache, and nothing else from the set
 * that was first suspected. tracked_applications is named nowhere in this repository either - not in a migration,
 * not in a query, not in a type - so there is nothing to record and nothing writing to it. compensation_log is a
 * proposed table that src/lib/saga/compensationLog.ts documents as not wired into any live flow; it returns
 * { ok: false } and never throws, so it is dormant by design, not a silent failure, and it is not recorded here.
 *
 * This list is what makes a green freshness check mean something. The check below proves the dump matches the
 * migrations; it does not prove the migrations describe the database. Those are different claims, and the second
 * one is the one that decides whether the database can be rebuilt from this repository. It cannot:
 * supabase/migrations/20261106l_job_archival.sql creates public.jobs_archive with
 * `LIKE public.jobs INCLUDING DEFAULTS INCLUDING CONSTRAINTS`, and public.jobs is created nowhere in the repo.
 */
export const BASELINE_OBJECTS = [
  "jobs",
  "job_locations",
  "radar_aggregate_cache",
] as const;

export interface SchemaDumpOptions {
  date?: string;
  migrationsDir?: string;
}

export interface FreshnessCheckResult {
  fresh: boolean;
  reasons: string[];
  expectedCount: number;
  actualCount: number;
  dumpDate: string | null;
  missingMigrations: string[];
  /** Baseline objects created in neither the dump nor the baseline file. */
  missingBaselineObjects: string[];
}

/**
 * Reads all migration files in lexical order and produces a consolidated
 * schema representation with a dated freshness header.
 */
export function generateSchemaDump(options: SchemaDumpOptions = {}): string {
  const migrationsDir = options.migrationsDir ?? DEFAULT_MIGRATIONS_DIR;
  const date = options.date ?? new Date().toISOString().slice(0, 10);

  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Migrations directory not found: ${migrationsDir}`);
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const lines: string[] = [
    "-- ==============================================================================",
    "-- CareerMonke Schema Representation (Generated from Migrations)",
    `-- Freshness Header: Generated on ${date}`,
    `-- Migrations Count: ${files.length}`,
    "-- DO NOT EDIT DIRECTLY. Regenerate using: npx tsx scripts/generate-schema-dump.ts",
    "-- ==============================================================================",
    "",
  ];

  for (const file of files) {
    const filePath = path.join(migrationsDir, file);
    const content = fs.readFileSync(filePath, "utf8").trim();

    lines.push(
      "-- ------------------------------------------------------------------------------",
      `-- Migration: ${file}`,
      "-- ------------------------------------------------------------------------------",
      content,
      "",
      ""
    );
  }

  return lines.join("\n");
}

/**
 * Regenerates the schema dump file on disk.
 */
export function writeSchemaDump(
  dumpPath = DEFAULT_SCHEMA_DUMP_PATH,
  options: SchemaDumpOptions = {}
): void {
  const content = generateSchemaDump(options);
  const dir = path.dirname(dumpPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(dumpPath, content, "utf8");
}

/**
 * Checks whether the schema dump representation matches current migrations.
 */
export function checkSchemaDumpFreshness(
  dumpPath = DEFAULT_SCHEMA_DUMP_PATH,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
  baselinePath = DEFAULT_BASELINE_PATH
): FreshnessCheckResult {
  const reasons: string[] = [];
  const missingMigrations: string[] = [];

  if (!fs.existsSync(dumpPath)) {
    return {
      fresh: false,
      reasons: [`Schema dump file does not exist at: ${dumpPath}`],
      expectedCount: 0,
      actualCount: 0,
      dumpDate: null,
      missingMigrations: [],
      missingBaselineObjects: [],
    };
  }

  if (!fs.existsSync(migrationsDir)) {
    return {
      fresh: false,
      reasons: [`Migrations directory does not exist at: ${migrationsDir}`],
      expectedCount: 0,
      actualCount: 0,
      dumpDate: null,
      missingMigrations: [],
      missingBaselineObjects: [],
    };
  }

  const dumpContent = fs.readFileSync(dumpPath, "utf8");

  // 1. Verify dated freshness header
  const headerMatch = dumpContent.match(/-- Freshness Header: Generated on ([0-9]{4}-[0-9]{2}-[0-9]{2})/);
  if (!headerMatch) {
    reasons.push("Schema dump is missing a dated freshness header (-- Freshness Header: Generated on YYYY-MM-DD).");
  }
  const dumpDate = headerMatch ? headerMatch[1] : null;

  // 2. Verify migration count in header
  const countMatch = dumpContent.match(/-- Migrations Count: ([0-9]+)/);
  const headerCount = countMatch ? parseInt(countMatch[1], 10) : -1;

  // 3. Scan disk migrations
  const diskMigrations = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  if (headerCount !== diskMigrations.length) {
    reasons.push(
      `Migrations count mismatch: header specifies ${headerCount}, but found ${diskMigrations.length} files in ${migrationsDir}.`
    );
  }

  // 4. Verify each migration is present in the dump
  for (const migration of diskMigrations) {
    const marker = `-- Migration: ${migration}`;
    if (!dumpContent.includes(marker)) {
      missingMigrations.push(migration);
      reasons.push(`Migration ${migration} is missing from the consolidated schema dump.`);
    }
  }

  // 5. Verify byte-exact content parity when header is present
  if (dumpDate && reasons.length === 0) {
    const expectedContent = generateSchemaDump({ date: dumpDate, migrationsDir });
    if (dumpContent !== expectedContent) {
      reasons.push(
        "Consolidated schema dump content does not match current migration files. Run 'npx tsx scripts/generate-schema-dump.ts' to regenerate."
      );
    }
  }

  // 6. Verify the objects that live only in the database are recorded somewhere this repository can replay from.
  //    Steps 1-5 compare the dump to the migrations, so a byte-perfect dump still passes while five of the
  //    database's own tables are described nowhere. A reader of a green check has to be able to conclude more than
  //    "the migrations were copied correctly", so the baseline objects are checked here rather than left to a note.
  const baselineContent = fs.existsSync(baselinePath) ? fs.readFileSync(baselinePath, "utf8") : null;
  const missingBaselineObjects: string[] = [];
  for (const object of BASELINE_OBJECTS) {
    const creates = new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?"?public"?\\.?"?${object}"?\\s*\\(`, "i");
    const inDump = creates.test(dumpContent);
    const inBaseline = baselineContent ? creates.test(baselineContent) : false;
    if (!inDump && !inBaseline) {
      missingBaselineObjects.push(object);
      reasons.push(
        `public.${object} is created in neither the schema dump nor ${path.relative(process.cwd(), baselinePath)}. A database rebuilt from this repository would not have it.`
      );
    }
  }
  if (baselineContent === null && missingBaselineObjects.length > 0) {
    reasons.push(
      `The baseline file ${path.relative(process.cwd(), baselinePath)} is missing. It records the objects that exist in the database and in no migration, and it must not be run.`
    );
  }

  return {
    fresh: reasons.length === 0,
    reasons,
    expectedCount: diskMigrations.length,
    actualCount: headerCount,
    dumpDate,
    missingMigrations,
    missingBaselineObjects,
  };
}
