/**
 * scripts/test-source-health-freshness.ts
 *
 * Row 46 wiring test: check-source-health.ts must call the #791 per-source
 * freshness evaluator (previously merged but unwired) and map its verdicts
 * onto the gate's exit codes (1 = degraded alert, 2 = unavailable,
 * not_configured = old behavior preserved).
 *
 * Usage: npx tsx scripts/test-source-health-freshness.ts  -> exit 0 on pass
 */
import assert from "assert";
import fs from "fs";
import { evaluateSourceFreshness } from "../src/lib/observability/sourceHealth";

const src = fs.readFileSync("scripts/check-source-health.ts", "utf8");

// 1. Evaluator is imported and called with env-configured policy.
assert.ok(
  src.includes('import { evaluateSourceFreshness, evaluateSourceHealth } from "../src/lib/observability/sourceHealth";'),
  "script must import evaluateSourceFreshness"
);
assert.ok(src.includes("SOURCE_HEALTH_EXPECTED_SOURCES"), "expectedSources must come from env (opt-in)");
assert.ok(src.includes("SOURCE_HEALTH_SOURCE_STALE_HOURS"), "per-source stale hours must come from env");
assert.ok(src.includes("evaluateSourceFreshness("), "evaluator must be called");

// 2. Exit-code mapping pins.
assert.ok(src.includes('freshness.status === "degraded"'), "degraded freshness must map to the alert path");
assert.ok(src.includes("[SOURCE-HEALTH-ALERT] per-source freshness degraded"), "degraded freshness alerts");
assert.ok(
  src.includes('freshness.status === "insufficient_evidence" || freshness.status === "invalid"'),
  "insufficient/invalid freshness maps to unavailable"
);

// 3. Fixture semantics behind the mapping (evaluator behavior the gate now relies on).
const now = "2026-12-03T12:00:00.000Z";
const run = (status: string, finished: string, counts: Record<string, number>) => ({
  started_at: finished,
  finished_at: finished,
  status,
  per_source_counts: counts,
});
const policy = { expectedSources: ["wolt", "remoteok"], sourceStaleAfterHours: 24 };

// fresh for both -> healthy
const healthy = evaluateSourceFreshness(
  [run("success", "2026-12-03T06:00:00.000Z", { wolt: 10, remoteok: 5 })],
  policy,
  now
);
assert.equal(healthy.status, "healthy");

// one source stale -> degraded (gate exits 1)
const stale = evaluateSourceFreshness(
  [
    run("success", "2026-12-03T06:00:00.000Z", { remoteok: 5 }),
    run("success", "2026-12-01T00:00:00.000Z", { wolt: 10 }),
  ],
  policy,
  now
);
assert.equal(stale.status, "degraded");
assert.equal(stale.staleSources[0]?.source, "wolt");

// expected source never seen -> degraded (gate exits 1)
const neverSeen = evaluateSourceFreshness([run("success", "2026-12-03T06:00:00.000Z", { remoteok: 5 })], policy, now);
assert.equal(neverSeen.status, "degraded");
assert.deepEqual(neverSeen.neverSeenSources, ["wolt"]);

// no expected sources configured -> not_configured (gate keeps old behavior)
const unconfigured = evaluateSourceFreshness([run("success", now, { wolt: 1 })], { expectedSources: [], sourceStaleAfterHours: 24 }, now);
assert.equal(unconfigured.status, "not_configured");

console.log("test-source-health-freshness: all checks passed");
