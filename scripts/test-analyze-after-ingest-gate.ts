/**
 * The ANALYZE gate counts updates as well as inserts.
 *
 * A shard that mostly updates moves n_mod_since_analyze exactly as a shard that
 * mostly inserts, so the old inserts-only gate skipped the refresh for the shape
 * that needs it most (run 48637859403: 100 inserts, 4,446 updates, no ANALYZE).
 * Run: npx tsx scripts/test-analyze-after-ingest-gate.ts
 */
import * as fs from "fs";
import { analyzeWork, shouldAnalyzeAfterIngest } from "./lib/analyze-gate";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// The shape that used to be skipped: mostly updates, almost no inserts.
check("a mostly-updating shard refreshes stats", shouldAnalyzeAfterIngest(100, 4446, 1000));
// The shape that always worked, kept working.
check("a mostly-inserting shard refreshes stats", shouldAnalyzeAfterIngest(5000, 12, 1000));
// A quiet shard still leaves it to autovacuum.
check("a quiet shard does not refresh", !shouldAnalyzeAfterIngest(10, 40, 1000));
check("the boundary is inclusive", shouldAnalyzeAfterIngest(600, 400, 1000));
check("one row under the boundary does not refresh", !shouldAnalyzeAfterIngest(600, 399, 1000));
// INGEST_ANALYZE_MIN_INSERTS=0 restores always-analyze.
check("threshold 0 always refreshes", shouldAnalyzeAfterIngest(0, 0, 0));
check("an unusable threshold always refreshes", shouldAnalyzeAfterIngest(0, 0, Number.NaN));
// Counts are counts: a negative can never subtract from the other side.
check("negative counts are clamped", analyzeWork(-5, 10) === 10 && analyzeWork(0, 0) === 0);
check("work is the sum of both sides", analyzeWork(120, 880) === 1000);

const ingest = fs.readFileSync("scripts/ingest.ts", "utf8");
check(
  "ingest decides through the shared helper",
  /shouldAnalyzeAfterIngest\(summary\.totalInserted, summary\.totalUpdated/.test(ingest)
);
check(
  "ingest no longer gates on inserts alone",
  !/shouldAnalyze\s*=\s*summary\.totalInserted\s*>=/.test(ingest)
);
check(
  "the skip log reports rows written, not inserts",
  /Skipping post-ingest ANALYZE: \$\{analyzeRows\} rows written/.test(ingest)
);
check(
  "the call is still guarded to live runs", /if \(supabase && !isDryRun && shouldAnalyze\) \{/.test(ingest)
);
check(
  "ingest refreshes stats through the shared policy helper",
  ingest.includes("await refreshPlannerStats(")
);

const runner = fs.readFileSync("scripts/suite-runner.ts", "utf8");
check(
  "suite runner registers this test",
  runner.includes("scripts/test-analyze-after-ingest-gate.ts")
);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
