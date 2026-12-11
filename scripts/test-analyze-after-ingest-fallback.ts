/**
 * Which ANALYZE call the run makes, including the fallback for an environment where the
 * per-table split is not applied yet.
 *
 * The split (analyze_jobs_stats + analyze_secondary_stats) is applied as SQL by the owner.
 * Until it is, the run falls back to analyze_after_ingest(); a missing function is a skip,
 * never a failure. A statement timeout on the new function must NOT trigger the fallback,
 * because that would spend a second budget on the tables the first one just failed to cover.
 *
 * Run: npx tsx scripts/test-analyze-after-ingest-fallback.ts
 */
import { refreshPlannerStats } from "./lib/analyze-gate";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

function fakeRpc(present: string[], failures: Record<string, string> = {}) {
  const calls: string[] = [];
  const rpc = async (fn: string) => {
    calls.push(fn);
    if (failures[fn]) return { error: { message: failures[fn] } };
    if (!present.includes(fn)) {
      return { error: { message: `Could not find the function public.${fn} in the schema cache` } };
    }
    return { error: null };
  };
  return { rpc, calls };
}

async function main() {
  const both = fakeRpc(["analyze_jobs_stats", "analyze_secondary_stats"]);
  const splitOutcome = await refreshPlannerStats(both.rpc);
  check("split present: jobs, then secondary", both.calls.join(",") === "analyze_jobs_stats,analyze_secondary_stats");
  check("split present: all three tables refreshed", splitOutcome.path === "split" && splitOutcome.refreshed.length === 3);

  const neither = fakeRpc(["analyze_after_ingest"]);
  const legacyOutcome = await refreshPlannerStats(neither.rpc);
  check("split missing: falls back to analyze_after_ingest", neither.calls.join(",") === "analyze_jobs_stats,analyze_after_ingest");
  check("split missing: reported as legacy", legacyOutcome.path === "legacy" && legacyOutcome.refreshed.length === 3);

  const half = fakeRpc(["analyze_jobs_stats", "analyze_after_ingest"]);
  const mixedOutcome = await refreshPlannerStats(half.rpc);
  check(
    "secondary missing: jobs stays split, the legacy call covers the rest",
    half.calls.join(",") === "analyze_jobs_stats,analyze_secondary_stats,analyze_after_ingest"
  );
  check("secondary missing: reported as mixed", mixedOutcome.path === "mixed");

  const timedOut = fakeRpc(["analyze_jobs_stats", "analyze_secondary_stats"], {
    analyze_jobs_stats: "canceling statement due to statement timeout",
  });
  const errorOutcome = await refreshPlannerStats(timedOut.rpc);
  check("a timeout is not a missing function: no fallback call", timedOut.calls.join(",") === "analyze_jobs_stats");
  check(
    "a timeout is reported, not swallowed",
    errorOutcome.path === "error" && errorOutcome.errors[0].includes("statement timeout")
  );

  const nothing = fakeRpc([], {
    analyze_after_ingest: "Could not find the function public.analyze_after_ingest in the schema cache",
  });
  const skipped: string[] = [];
  const nothingOutcome = await refreshPlannerStats(nothing.rpc, (l) => skipped.push(l));
  check(
    "nothing applied: a clean skip, not a failure",
    nothingOutcome.path === "error" && skipped.some((l) => l.includes("not applied yet"))
  );

  const secondaryFailed = fakeRpc(["analyze_jobs_stats", "analyze_secondary_stats"], {
    analyze_secondary_stats: "canceling statement due to statement timeout",
  });
  const partialOutcome = await refreshPlannerStats(secondaryFailed.rpc);
  check("secondary timed out: jobs still reported refreshed", partialOutcome.refreshed.join(",") === "jobs");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
