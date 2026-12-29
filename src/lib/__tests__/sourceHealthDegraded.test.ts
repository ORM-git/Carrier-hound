/**
 * A run that degraded is not a clean run, and nothing was saying so (29 Dec 2026).
 *
 * `recordDegradation` in scripts/ingest.ts catches a failure in a non-critical step, prints a log line, and the run is
 * written with `error = 'degraded: <feature>: <reason>'` and `status = 'warning'`. Nothing about that sets the exit
 * code, so the workflow concludes green; and `check-source-health.ts` judges freshness with
 * `visitEvidence: "success_or_warning"`, which accepts a warning row as proof a family was visited. So the one place
 * the fact landed was the one place nothing read.
 *
 * Measured 28-29 Dec 2026: the category fill's read failed with "upstream request timeout" on three of five
 * consecutive ingest runs (#405, #407, #408), while #404 and #406 filled 1,000 rows each. Every gate stayed green
 * through all five. That is the defect these cells close: not the fill, the silence around it.
 *
 * The rule the cells hold: a degradation is reported, and it never fails the gate - a gate that is red for something
 * that is not the ingest's verdict cannot be told from a broken one (the 28 Dec policy on bot refusals).
 */
import { describe, expect, it } from "vitest";
import { evaluateDegradedRuns, parseDegradedNotes, type IngestRunSnapshot } from "@/lib/observability/sourceHealth";
import { decideSourceHealthGate } from "@/lib/observability/sourceHealthGate";

/** A completed run row, with the fields the reading uses and nothing else it could lean on. */
function run(over: { status?: string; finishedAt?: string; error?: string | null } = {}): IngestRunSnapshot {
  return {
    started_at: "2026-12-28T17:07:38.000Z",
    finished_at: over.finishedAt ?? "2026-12-28T19:00:39.000Z",
    status: over.status ?? "warning",
    error: over.error ?? null,
  } as unknown as IngestRunSnapshot;
}

const healthyFreshness = {
  status: "healthy",
  staleSources: [],
  neverSeenSources: [],
  unknownSources: [],
  insufficientEvidenceSources: [],
} as any;

describe("reading the degraded notes off a row", () => {
  it("names every feature the row degraded, with its reason", () => {
    expect(parseDegradedNotes("degraded: category fill: upstream request timeout; claims: boom")).toEqual([
      { feature: "category fill", reason: "upstream request timeout" },
      { feature: "claims", reason: "boom" },
    ]);
  });

  it("keeps a colon inside the reason, and splits only on the first one", () => {
    expect(parseDegradedNotes("degraded: category fill: read failed: upstream request timeout")).toEqual([
      { feature: "category fill", reason: "read failed: upstream request timeout" },
    ]);
  });

  it("does not read an ordinary error as a degradation", () => {
    expect(parseDegradedNotes("run watchdog: no completion 10 min after the deadline")).toEqual([]);
    expect(parseDegradedNotes("boom")).toEqual([]);
    expect(parseDegradedNotes(null)).toEqual([]);
    expect(parseDegradedNotes("")).toEqual([]);
  });

  it("ignores a trailing note that is not a feature, which the row appends with the same separator", () => {
    expect(parseDegradedNotes("degraded: category fill: upstream request timeout; the run was 101 minutes")).toEqual([
      { feature: "category fill", reason: "upstream request timeout" },
    ]);
  });
});

describe("reading the window", () => {
  it("counts the runs that degraded, and keeps the newest reason for each feature", () => {
    const reading = evaluateDegradedRuns([
      run({ finishedAt: "2026-12-28T19:00:39.000Z", error: "degraded: category fill: upstream request timeout" }),
      run({ finishedAt: "2026-12-28T16:45:31.000Z", error: "degraded: category fill: upstream request timeout" }),
      run({ finishedAt: "2026-12-28T15:04:06.000Z", status: "success", error: null }),
    ]);
    expect(reading.status).toBe("present");
    expect(reading.runsExamined).toBe(3);
    expect(reading.runsWithDegradation).toBe(2);
    expect(reading.features).toHaveLength(1);
    expect(reading.features[0]).toMatchObject({
      feature: "category fill",
      runs: 2,
      newestAt: "2026-12-28T19:00:39.000Z",
      reason: "upstream request timeout",
    });
  });

  it("says none when every completed run answered cleanly", () => {
    const reading = evaluateDegradedRuns([run({ status: "success" }), run({ status: "success" })]);
    expect(reading.status).toBe("none");
    expect(reading.features).toEqual([]);
  });

  it("says unknown rather than none when nothing completed", () => {
    const reading = evaluateDegradedRuns([
      { started_at: "2026-12-28T19:00:24.000Z", status: "running", finished_at: null } as any,
    ]);
    expect(reading.status).toBe("unknown");
  });

  it("does not count a failed run's ordinary error as a degradation", () => {
    const reading = evaluateDegradedRuns([run({ status: "failed", error: "boom" })]);
    expect(reading.status).toBe("none");
  });
});

describe("the gate", () => {
  it("reports a degraded window as one warning naming the feature, the reason and how many runs", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      degradedRuns: evaluateDegradedRuns([
        run({ error: "degraded: category fill: upstream request timeout" }),
        run({ finishedAt: "2026-12-28T16:45:31.000Z", error: "degraded: category fill: upstream request timeout" }),
        run({ status: "success" }),
      ]),
    });
    expect(decision.exitCode).toBe(0);
    expect(decision.alert).toBeUndefined();
    expect(decision.warnings).toHaveLength(1);
    expect(decision.warnings?.[0]).toContain("category fill");
    expect(decision.warnings?.[0]).toContain("upstream request timeout");
    expect(decision.warnings?.[0]).toContain("2 of 3");
  });

  it("says nothing at all about a clean window", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      degradedRuns: evaluateDegradedRuns([run({ status: "success" }), run({ status: "success" })]),
    });
    expect(decision.exitCode).toBe(0);
    expect(decision.warnings ?? []).toEqual([]);
  });

  it("still reports the degraded feature when the ingest is also red for its own reason", () => {
    // The two signals must not swallow each other: a stale success keeps its exit code, and the degradation is still
    // named beside it, because the repair being broken is not explained by the freshness rule.
    const decision = decideSourceHealthGate({
      health: { status: "degraded", reason: "no completed ingest run in 14h" },
      freshness: healthyFreshness,
      degradedRuns: evaluateDegradedRuns([run({ error: "degraded: category fill: upstream request timeout" })]),
    });
    expect(decision.exitCode).toBe(1);
    expect(decision.error).toContain("[SOURCE-HEALTH-ALERT]");
    expect((decision.warnings ?? []).join(" ")).toContain("category fill");
  });
});
