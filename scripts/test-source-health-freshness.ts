/**
 * scripts/test-source-health-freshness.ts
 *
 * Row 46 wiring test: check-source-health.ts must call the #791 per-source
 * freshness evaluator (previously merged but unwired) and map its verdicts
 * onto the gate's exit codes (1 = degraded alert, 2 = unavailable,
 * not_configured = unavailable).
 *
 * Usage: npx tsx scripts/test-source-health-freshness.ts  -> exit 0 on pass
 */
import assert from "assert";
import fs from "fs";
import { evaluateSourceFreshness } from "../src/lib/observability/sourceHealth";
import { decideSourceHealthGate } from "../src/lib/observability/sourceHealthGate";

const src = fs.readFileSync("scripts/check-source-health.ts", "utf8");

// 1. Wiring, as one pattern over the source rather than a scan for exact lines. The mapping itself moved into
// decideSourceHealthGate, so asserting its text here is what broke this test when the code moved: the gate's
// behaviour is asserted directly in section 2 instead.
assert.ok(
  /decideSourceHealthGate\(\{[\s\S]{0,200}freshness,[\s\S]{0,200}\}\)/.test(src),
  "script must hand the freshness verdict to decideSourceHealthGate"
);
assert.ok(/evaluateSourceFreshness\(/.test(src), "script must call evaluateSourceFreshness");
assert.ok(src.includes("SOURCE_HEALTH_EXPECTED_SOURCES"), "expectedSources must come from env");
assert.ok(src.includes("SOURCE_HEALTH_SOURCE_STALE_HOURS"), "per-source stale hours must come from env");

// 2. The gate's behaviour, which is what the wiring exists to produce.
const healthyHealth = { status: "healthy" as const, reason: null };
const notConfigured = { status: "not_configured" as const, referenceTime: "2026-12-03T12:00:00.000Z", staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] };
const degradedFreshness = { status: "degraded" as const, referenceTime: "2026-12-03T12:00:00.000Z", staleSources: [{ source: "wolt", lastSuccessAt: "2026-12-01T00:00:00.000Z", hoursStale: 60 }], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] };

const degradedDecision = decideSourceHealthGate({ health: healthyHealth, freshness: degradedFreshness, expectedSourceCount: 2 } as any);
assert.equal(degradedDecision.exitCode, 1, "degraded freshness must exit 1");
assert.equal(degradedDecision.alert?.kind, "degraded", "degraded freshness must raise the alert");
assert.ok(String(degradedDecision.error).includes("[SOURCE-HEALTH-ALERT]"), "degraded freshness must be an alert line");

const unconfiguredDecision = decideSourceHealthGate({ health: healthyHealth, freshness: notConfigured, expectedSourceCount: 0 } as any);
assert.equal(unconfiguredDecision.exitCode, 2, "not_configured is unavailable, never a pass");
assert.ok(unconfiguredDecision.error?.includes("[SOURCE-HEALTH-UNAVAILABLE] per-source freshness not_configured"));

const brokenHealthDecision = decideSourceHealthGate({ health: { status: "degraded" as const, reason: "2 shards failed" }, freshness: notConfigured, expectedSourceCount: 0 } as any);
assert.equal(brokenHealthDecision.exitCode, 1, "a failing shard is red whatever freshness says");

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
