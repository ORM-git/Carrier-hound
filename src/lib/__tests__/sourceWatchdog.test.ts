/**
 * A run that needed the deadline watchdog is not a clean visit (27 Dec 2026).
 *
 * The watchdog fires only when a source is still in flight ten minutes past the source deadline. The run then records
 * itself, so the row says `warning`; the health rule calls a warning shard "a finished shard, not a failing one", and
 * freshness counts a warning row as a visit. Measured on 25 Dec: a run hung on greenhouse-albedo, closed warning with
 * total_failed 0, and every gate stayed green - the only trace was a note in the error column that nothing read.
 *
 * These cells hold the three readings that close it: the marker, the cycle verdict, and the freshness exclusion.
 */
import { describe, expect, it } from "vitest";
import {
  evaluateSourceFreshness,
  evaluateSourceHealth,
  evaluateWatchdogRuns,
  runWatchdogFiring,
  type IngestRunSnapshot,
} from "@/lib/observability/sourceHealth";
import { decideSourceHealthGate } from "@/lib/observability/sourceHealthGate";

const NOW = "2026-12-25T09:30:00.000Z";

/** A completed shard row. `watchdog` writes the marker the ingest puts in coverage when the timer fired. */
function run(over: {
  cycle?: string;
  shard?: number;
  status?: string;
  finishedAt?: string;
  watchdog?: { fired_at?: string; source_id?: string | null } | null;
  error?: string | null;
  sources?: Record<string, number>;
}): IngestRunSnapshot {
  // A one-shard cycle, declared as such: these cells are about the watchdog, and a cycle that is missing eleven shards
  // would be judged incomplete for a reason that has nothing to do with them.
  const coverage: Record<string, unknown> = {
    cycle_id: over.cycle ?? "51718846903-1",
    shard_id: over.shard ?? 0,
    expected_shards: 1,
    covered_shards: [over.shard ?? 0],
  };
  if (over.watchdog) coverage.watchdog = over.watchdog;
  return {
    started_at: "2026-12-25T07:05:09.000Z",
    finished_at: over.finishedAt ?? "2026-12-25T08:56:18.000Z",
    status: over.status ?? "warning",
    error: over.error ?? null,
    coverage,
    per_source_counts: { ...(over.sources ?? { "greenhouse:albedo": 0 }) },
  } as unknown as IngestRunSnapshot;
}

describe("the watchdog marker", () => {
  it("is read off coverage when the ingest wrote it", () => {
    const firing = runWatchdogFiring(
      run({ watchdog: { fired_at: "2026-12-25T08:55:30.000Z", source_id: "greenhouse:albedo" } })
    );
    expect(firing).toEqual({ firedAt: "2026-12-25T08:55:30.000Z", sourceId: "greenhouse:albedo" });
  });

  it("is recognised on rows written before the marker existed, by the note they carry", () => {
    const firing = runWatchdogFiring(
      run({ error: 'run watchdog: no completion 10 min after the 100-minute source deadline; the source in flight (greenhouse:albedo) did not return' })
    );
    expect(firing).not.toBeNull();
  });

  it("is absent on a clean run, and on a run that merely failed", () => {
    expect(runWatchdogFiring(run({}))).toBeNull();
    expect(runWatchdogFiring(run({ status: "failed", error: "boom" }))).toBeNull();
  });
});

describe("reading the newest completed cycle", () => {
  it("names the firing with its shard, source and instant", () => {
    const reading = evaluateWatchdogRuns([
      run({ shard: 11, watchdog: { fired_at: "2026-12-25T08:55:30.000Z", source_id: "greenhouse:albedo" } }),
      run({ shard: 3, finishedAt: "2026-12-25T08:56:18.000Z" }),
    ]);
    expect(reading.status).toBe("fired");
    expect(reading.firings).toHaveLength(1);
    expect(reading.firings[0]).toMatchObject({ shardId: 11, sourceId: "greenhouse:albedo" });
  });

  it("says none when the newest cycle is clean, even if an older one fired", () => {
    const reading = evaluateWatchdogRuns([
      run({ cycle: "51800000000-1", shard: 11, watchdog: { fired_at: "2026-12-25T08:55:30.000Z" } }),
      run({ cycle: "51718846903-1", shard: 3, finishedAt: "2026-12-25T09:20:00.000Z" }),
    ]);
    expect(reading.status).toBe("none");
  });

  it("says unknown rather than none when nothing completed", () => {
    const reading = evaluateWatchdogRuns([{ started_at: "2026-12-25T09:00:00.000Z", status: "running", finished_at: null } as any]);
    expect(reading.status).toBe("unknown");
  });
});

describe("the cycle verdict", () => {
  it("does not call a cycle healthy when one of its shards needed the watchdog", () => {
    const result = evaluateSourceHealth(
      [run({ shard: 11, watchdog: { fired_at: "2026-12-25T08:55:30.000Z", source_id: "greenhouse:albedo" } })],
      { maxFailuresInWindow: 1, staleAfterHours: 48 },
      NOW
    );
    expect(result.status).not.toBe("healthy");
    expect(String(result.reason)).toContain("run watchdog");
  });

  it("still calls the same cycle healthy when nothing fired", () => {
    const result = evaluateSourceHealth([run({ shard: 11 })], { maxFailuresInWindow: 1, staleAfterHours: 48 }, NOW);
    expect(result.status).toBe("healthy");
  });
});

describe("freshness", () => {
  it("does not let a watchdog row prove a visit for the board it hung on", () => {
    const result = evaluateSourceFreshness(
      [run({ shard: 11, watchdog: { fired_at: "2026-12-25T08:55:30.000Z", source_id: "greenhouse:albedo" } })],
      { expectedSources: ["greenhouse:albedo"], sourceStaleAfterHours: 48, visitEvidence: "success_or_warning" },
      NOW
    );
    expect(result.status).not.toBe("healthy");
  });

  it("does let an ordinary warning row prove one, which is the behaviour this changes for the watchdog alone", () => {
    const result = evaluateSourceFreshness(
      [run({ shard: 11 })],
      { expectedSources: ["greenhouse:albedo"], sourceStaleAfterHours: 48, visitEvidence: "success_or_warning" },
      NOW
    );
    expect(result.status).toBe("healthy");
  });
});

describe("the gate", () => {
  it("degrades on a single firing, and names the shard and the source", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: { status: "healthy", staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] } as any,
      watchdog: evaluateWatchdogRuns([
        run({ shard: 11, watchdog: { fired_at: "2026-12-25T08:55:30.000Z", source_id: "greenhouse:albedo" } }),
      ]),
    });
    expect(decision.exitCode).toBe(1);
    expect(decision.error).toContain("[SOURCE-HEALTH-ALERT]");
    expect(decision.error).toContain("greenhouse:albedo");
    expect(decision.error).toContain("shard 11");
  });

  it("leaves a clean cycle green", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: { status: "healthy", staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] } as any,
      watchdog: evaluateWatchdogRuns([run({ shard: 11 })]),
    });
    expect(decision.exitCode).toBe(0);
  });
});
