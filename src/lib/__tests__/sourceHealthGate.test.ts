import { describe, expect, it } from "vitest";
import { decideSourceHealthGate } from "@/lib/observability/sourceHealthGate";
import {
  evaluateSourceFreshness,
  evaluateSourceHealth,
  type IngestRunSnapshot,
  type SourceFreshnessResult,
  type SourceHealthResult,
} from "@/lib/observability/sourceHealth";

const NOW = "2026-12-12T05:15:00.000Z";

/** The gate's freshness half, in the shapes evaluateSourceFreshness produces. */
function freshness(over: Partial<SourceFreshnessResult> = {}): SourceFreshnessResult {
  return {
    status: "not_configured",
    referenceTime: NOW,
    staleSources: [],
    neverSeenSources: [],
    unknownSources: [],
    insufficientEvidenceSources: [],
    ...over,
  };
}

function health(over: Partial<SourceHealthResult> = {}): SourceHealthResult {
  return { status: "healthy", ...over };
}

describe("the gate's exit code, which is what the cron workflow reads", () => {
  // The defect this pins: the script's catch-all `status !== "healthy"` branch caught the amber verdict it had
  // just printed, attempted an unavailable alert and exited 2, so the job stayed red while nothing had failed.
  it("an incomplete verdict with freshness not configured exits 0, with a notice and no alert", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "4 of the last 6 cycles did not complete; none failed." }),
      freshness: freshness(),
    });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.error).toBeUndefined();
    expect(d.notice).toContain("incomplete");
    expect(d.notice).toContain("4 of the last 6 cycles did not complete");
  });

  it("an incomplete verdict with freshness healthy also exits 0", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "intermittent: 2 of the last 6 cycles did not complete; none failed" }),
      freshness: freshness({ status: "healthy" }),
    });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.notice).toContain("intermittent");
  });

  it("an incomplete verdict whose freshness cannot be judged is still unavailable evidence: exit 2, no alert", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "2 of the last 6 cycles did not complete" }),
      freshness: freshness({ status: "insufficient_evidence", insufficientEvidenceSources: ["linkedin"] }),
    });
    expect(d.exitCode).toBe(2);
    expect(d.alert).toBeUndefined();
    expect(d.error).toContain("insufficient_evidence");
    expect(d.error).toContain("linkedin");
  });

  it("a degraded verdict exits 1 and alerts, whatever freshness says", () => {
    for (const f of [freshness(), freshness({ status: "healthy" }), freshness({ status: "degraded" })]) {
      const d = decideSourceHealthGate({ health: health({ status: "degraded", reason: "Cycle c had failing shard(s): 0." }), freshness: f });
      expect(d.exitCode).toBe(1);
      expect(d.alert?.kind).toBe("degraded");
      expect(d.error).toContain("failing shard");
    }
  });

  it("a stale per-source record exits 1 on its own, even when the cycle verdict is healthy", () => {
    const d = decideSourceHealthGate({
      health: health(),
      freshness: freshness({
        status: "degraded",
        staleSources: [{ source: "linkedin", lastSuccessAt: "2026-12-10T00:00:00.000Z" }],
      }),
    });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.alert?.summary).toContain("linkedin");
  });

  it("no data, invalid input and in-progress cycles stay unavailable: exit 2 with an alert", () => {
    for (const status of ["no_data", "invalid", "in_progress"] as const) {
      const d = decideSourceHealthGate({ health: health({ status, reason: `${status} reason` }), freshness: freshness() });
      expect(d.exitCode).toBe(2);
      expect(d.alert?.kind).toBe("unavailable");
    }
  });

  it("healthy freshness that is short of evidence exits 2 without an email attempt", () => {
    for (const status of ["insufficient_evidence", "invalid"] as const) {
      const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status }) });
      expect(d.exitCode).toBe(2);
      expect(d.alert).toBeUndefined();
    }
  });

  it("a clean run exits 0 and names the sources it judged when freshness is configured", () => {
    const unconfigured = decideSourceHealthGate({ health: health(), freshness: freshness() });
    expect(unconfigured.exitCode).toBe(0);
    expect(unconfigured.message).toBe("Source health is healthy.");
    expect(unconfigured.notice).toBeUndefined();

    const configured = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), expectedSourceCount: 3 });
    expect(configured.exitCode).toBe(0);
    expect(configured.message).toContain("3 configured source(s)");
  });
});

describe("the 12 December shape, from ingest_runs rows to the exit code", () => {
  // Four dispatches were cancelled two seconds after creation and wrote no ingest_runs row, so the check saw four
  // cycles that never finished and no shard that failed. The classifier was right; the exit code was not.
  const at = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 60 * 60 * 1000).toISOString();
  const gapCycle = (id: string, hoursAgo: number): IngestRunSnapshot[] => [
    { started_at: at(hoursAgo), finished_at: at(hoursAgo), status: "success", coverage: { cycle_id: id, shard_id: 0, expected_shards: 2 } },
  ];
  const wholeCycle = (id: string, hoursAgo: number): IngestRunSnapshot[] =>
    [0, 1].map((shard_id) => ({
      started_at: at(hoursAgo),
      finished_at: at(hoursAgo),
      status: "success",
      coverage: { cycle_id: id, shard_id, expected_shards: 2 },
    }));

  const policy = { maxFailuresInWindow: 1, staleAfterHours: 12 };
  const rows = [
    ...wholeCycle("ok-new", 1),
    ...gapCycle("gap-1", 2),
    ...gapCycle("gap-2", 3),
    ...gapCycle("gap-3", 4),
    ...gapCycle("gap-4", 5),
    ...wholeCycle("ok-old", 6),
  ];

  it("classifies as incomplete and the gate lets the job pass", () => {
    const verdict = evaluateSourceHealth(rows, policy, NOW);
    expect(verdict.status).toBe("incomplete");
    expect(verdict.reason).toContain("did not complete");
    // The old sentence said "4 of the last 6 cycles failed" about cycles where nothing failed.
    expect(verdict.reason).not.toContain("cycles failed");

    const f = evaluateSourceFreshness(rows, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW);
    expect(f.status).toBe("not_configured");
    const d = decideSourceHealthGate({ health: verdict, freshness: f });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
  });

  it("still fails when the newest cycle has a shard that actually failed", () => {
    // A failed shard in the newest cycle is red on the consecutive rule, and isIncompleteOnly must not rescue it.
    const withFailure: IngestRunSnapshot[] = [
      { started_at: at(1), finished_at: at(1), status: "failed", coverage: { cycle_id: "new", shard_id: 0, expected_shards: 2 } },
      { started_at: at(1), finished_at: at(1), status: "success", coverage: { cycle_id: "new", shard_id: 1, expected_shards: 2 } },
      ...gapCycle("gap-1", 2),
      ...wholeCycle("ok-old", 3),
    ];
    const verdict = evaluateSourceHealth(withFailure, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("failing shard");
    const f = evaluateSourceFreshness(withFailure, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW);
    const d = decideSourceHealthGate({ health: verdict, freshness: f });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
  });

  it("still fails when two cycles inside the window have failing shards", () => {
    const flapping = rows.map((r) =>
      r.coverage?.cycle_id === "gap-2" || r.coverage?.cycle_id === "gap-3" ? { ...r, status: "failed" } : r
    );
    const verdict = evaluateSourceHealth(flapping, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("failed");
    expect(decideSourceHealthGate({ health: verdict, freshness: freshness() }).exitCode).toBe(1);
  });

  it("still fails when the gaps outlive the staleness window", () => {
    const chronic = [...gapCycle("gap-1", 2), ...gapCycle("gap-2", 3), ...wholeCycle("ok-old", 40)];
    const verdict = evaluateSourceHealth(chronic, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("Last success is older than");
    const d = decideSourceHealthGate({
      health: verdict,
      freshness: evaluateSourceFreshness(chronic, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW),
    });
    expect(d.exitCode).toBe(1);
  });
});

/**
 * A window holding only runs still in flight (13 Dec 2026).
 *
 * Since a run writes its ingest_runs row when it starts, the health cron can sample a window whose only rows are
 * status "running" with finished_at null. That is not evidence of a problem and it is not evidence of health: the run
 * is happening and freshness has not been judged. The exit code stays the unavailable one, and the line must say so,
 * because "Source health is healthy" printed by a gate that judged nothing is the worst of the three outcomes.
 */
describe("a window of only in-flight runs", () => {
  it("says the run is in flight and freshness was not judged, and never prints the healthy line", () => {
    const d = decideSourceHealthGate({
      health: {
        status: "in_progress",
        reason: "No completed ingest run in the window; the newest run is still in flight.",
      },
      freshness: freshness({ status: "insufficient_evidence" }),
      expectedSourceCount: 3,
    });
    expect(d.exitCode).toBe(2);
    expect(d.message).toBeUndefined();
    expect(String(d.error)).toContain("in flight");
    expect(String(d.error)).toContain("freshness has not been judged");
    expect(String(d.notice)).toContain("in progress");
    expect(d.alert?.kind).toBe("unavailable");
  });

  it("keeps the healthy line for a window that actually judged both questions", () => {
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), expectedSourceCount: 3 });
    expect(d.exitCode).toBe(0);
    expect(String(d.message)).toContain("Source health is healthy");
  });
});

describe("a closed gap is history, an open gap is a failure", () => {
  const base = {
    health: { status: "healthy", reason: null } as any,
    freshness: { status: "not_configured", staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] } as any,
    expectedSourceCount: 100,
  };
  const gap = (open: boolean) => ({
    status: "exceeded" as const, maxGapHours: 12.5,
    from: "2026-12-11T16:23:30.941Z", to: open ? "2026-12-13T06:52:14.483Z" : "2026-12-12T04:52:23.949Z",
    thresholdHours: 8, successes: 50, open,
  });

  it("a gap that closed inside the window is a notice and the job passes", () => {
    const d = decideSourceHealthGate({ ...base, successGaps: gap(false) });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(String(d.notice)).toContain("has since closed");
  });

  it("a gap that is still open is an error with an alert", () => {
    const d = decideSourceHealthGate({ ...base, successGaps: gap(true) });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(String(d.error)).toContain("no ingest cycle completed");
  });
});
