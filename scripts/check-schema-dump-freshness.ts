/**
 * CI Verification script: Schema Dump Freshness Check.
 *
 * Verifies that supabase/schema.generated.sql is up to date with all
 * migrations in supabase/migrations/ and includes a dated freshness header.
 * Exits with code 1 if stale, missing migrations, or missing header.
 *
 * Usage:
 *   npx tsx scripts/check-schema-dump-freshness.ts
 */

import { checkSchemaDumpFreshness, BASELINE_OBJECTS } from "./lib/schema-dump";

export function runCheckSchemaDumpFreshness(): boolean {
  const result = checkSchemaDumpFreshness();

  if (!result.fresh) {
    console.error("[SCHEMA-FRESHNESS] FAIL: Consolidated schema representation is stale, invalid, or missing a baseline object:");
    for (const reason of result.reasons) {
      console.error(`  - ${reason}`);
    }
    console.error(
      "\nTo fix: for a migration mismatch, run 'npx tsx scripts/generate-schema-dump.ts' and commit the updated supabase/schema.generated.sql."
    );
    console.error(
      "For a missing baseline object, the fix is NOT regeneration: that object exists in the database and in no migration, so it belongs in supabase/baseline-missing-objects.sql, which is a record and must never be run."
    );
    return false;
  }

  console.log(
    `[SCHEMA-FRESHNESS] PASS: the dump matches all ${result.expectedCount} migrations (dated ${result.dumpDate}) and the ${BASELINE_OBJECTS.length} baseline objects are recorded.`
  );
  console.log(
    "  What this proves: every migration is in the dump, and the objects that exist only in the database are recorded. What it does not prove: that the migrations describe the whole database. A green check here is not a rebuild test."
  );
  return true;
}

if (typeof process !== "undefined" && process.argv[1] && process.argv[1].endsWith("check-schema-dump-freshness.ts")) {
  const success = runCheckSchemaDumpFreshness();
  if (!success) {
    process.exit(1);
  }
}
