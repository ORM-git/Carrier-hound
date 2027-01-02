import { describe, expect, it } from "vitest";
import { workdayYieldWarnings, buildRunCoverage, evaluateSourceHealth, IngestRunSnapshot } from "@/lib/observability/sourceHealth";
const policy = { maxFailuresInWindow: 1, staleAfterHours: 24 };
const now = "2026-11-06T12:00:00.000Z";
describe("source health classification", () => {
  it("spots Workday losses across a recovery without comparing different shards", () => {
    const run = (hour: number, shard: number, fetched: number, verified: number, failed: number) => ({
      finished_at: new Date(Date.parse(now) - hour * 3600000).toISOString(),
      per_source_counts: { coverage: { shard_id: shard }, summary: { families: {
        workday: { boards: 12, boards_failed: failed, fetched, verified },
      } } },
    });
    const good = run(6, 1, 309, 259, 3);
    const low = run(3, 1, 102, 41, 9);
    const other = run(4, 2, 10, 2, 1);
    const alerts = workdayYieldWarnings([run(1, 1, 309, 259, 3), low, other, good], now);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("failed=9/12 (previous fetched=309, verified=259, failed=3)");
    expect(workdayYieldWarnings([run(3, 1, 102, 41, 3), good], now)).toHaveLength(1);
    expect(workdayYieldWarnings([other, good], now)).toEqual([]);
  });

  it("reports healthy for a recent success", () => {
    const result = evaluateSourceHealth([{ finished_at: "2026-11-06T10:00:00Z", status: "success" }], policy, now);
    expect(result.status).toBe("healthy");
    expect(result.lastSuccessAt).toBe("2026-11-06T10:00:00.000Z");
  });
  it("reports stale success as degraded", () => {
    const result = evaluateSourceHealth([{ finished_at: "2026-11-04T09:00:00Z", status: "success" }], policy, now);
    expect(result.status).toBe("degraded");
    expect(result.reason).toContain("older than 24h");
  });
  it("reports latest failed after success as degraded", () => {
    const result = evaluateSourceHealth([
      { finished_at: "2026-11-06T09:00:00Z", status: "success" },
      { finished_at: "2026-11-06T10:00:00Z", status: "failed" },
    ], policy, now);
    expect(result.status).toBe("degraded");
    expect(result.lastFailureAt).toBe("2026-11-06T10:00:00.000Z");
  });
  it("treats a warning run as a finished, healthy run (warning is not a failure)", () => {
    const result = evaluateSourceHealth([{ finished_at: "2026-11-06T10:00:00Z", status: "warning" }], policy, now);
    expect(result.status).toBe("healthy");
  });
  it("reports no_data, never silently healthy, on empty evidence", () => {
    expect(evaluateSourceHealth([], policy, now)).toEqual({ status: "no_data" });
  });
  it("validates the runs argument before touching it", () => {
    const result = evaluateSourceHealth(null as any, policy, now);
    expect(result).toEqual({ status: "invalid", reason: "runs must be an array." });
  });
  it("fails safely on malformed timestamps and policy", () => {
    expect(evaluateSourceHealth([{ finished_at: "bad", status: "success" }], policy, now).status).toBe("invalid");
    expect(evaluateSourceHealth([{ finished_at: now, status: "success" }], { maxFailuresInWindow: 0, staleAfterHours: 24 }, now).status).toBe("invalid");
    expect(evaluateSourceHealth([{ finished_at: now, status: "success" }], policy, "bad").status).toBe("invalid");
  });

  describe("cycle-aware sharded health", () => {
    const cycleRuns = (statuses: Array<string | null>, cycle_id = "cycle-w") =>
      statuses.map((status, shard_id) => ({
        started_at: "2026-11-06T10:45:00Z",
        finished_at: "2026-11-06T11:00:00Z",
        status,
        coverage: { cycle_id, shard_id, expected_shards: statuses.length },
      })) as IngestRunSnapshot[];
    const cyclePolicy = { maxFailuresInWindow: 1, staleAfterHours: 4 };
    const cycleNow = "2026-11-06T11:15:00.000Z";

    it("a complete cycle of success and warning shards is healthy", () => {
      const result = evaluateSourceHealth(cycleRuns(["warning", "success", "warning", "warning"]), cyclePolicy, cycleNow);
      expect(result.status).toBe("healthy");
    });
    it("a complete cycle where every shard warned (the 2026-12-07 shape) is healthy", () => {
      const result = evaluateSourceHealth(cycleRuns(Array(12).fill("warning")), cyclePolicy, cycleNow);
      expect(result.status).toBe("healthy");
    });
    it("one failed shard among warnings is still degraded and names the failed shard", () => {
      const result = evaluateSourceHealth(cycleRuns(["warning", "failed", "warning", "success"]), cyclePolicy, cycleNow);
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("failing shard(s): 1");
    });
    it("null and unknown statuses still fail the cycle", () => {
      for (const bad of [null, "weird"]) {
        const result = evaluateSourceHealth(cycleRuns(["success", bad, "warning"]), cyclePolicy, cycleNow);
        expect(result.status).toBe("degraded");
      }
    });
    it("a running shard is in flight, not a failed one", () => {
      // Since 13 Dec a run writes status "running" when it starts and updates the row when it ends, so a running row
      // means "this shard has not reported yet", which is the same evidence a missing row gives. A run that never
      // finishes still surfaces: the cycle goes overdue and reports incomplete, with the missing shard named.
      const result = evaluateSourceHealth(cycleRuns(["success", "running", "warning"]), cyclePolicy, cycleNow);
      expect(result.status).toBe("in_progress");
      const overdue = evaluateSourceHealth(
        cycleRuns(["success", "running", "warning"]),
        { ...cyclePolicy, cycleDeadlineMinutes: 1 },
        "2026-11-06T13:00:00.000Z"
      );
      expect(overdue.status).toBe("degraded");
      expect(String(overdue.reason || "")).toMatch(/incomplete/i);
    });
    it("warning shards do not hide a missing shard once the cycle is overdue", () => {
      const runs = cycleRuns(["warning", "warning", "warning"]).slice(0, 2).map((r) => ({ ...r, coverage: { ...r.coverage!, expected_shards: 3 } }));
      const result = evaluateSourceHealth(runs, { ...cyclePolicy, cycleDeadlineMinutes: 10 }, "2026-11-06T13:00:00.000Z");
      expect(result.status).toBe("degraded");
    });

    it("reports healthy for complete cycle when all expected shards are present and successful", () => {
      const runs: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        started_at: "2026-11-06T10:45:00Z",
        finished_at: "2026-11-06T11:00:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-complete", shard_id, expected_shards: 6 },
      }));
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 4 }, "2026-11-06T11:15:00.000Z");
      expect(result.status).toBe("healthy");
      expect(result.lastSuccessAt).toBe("2026-11-06T11:00:00.000Z");
    });

    it("treats an incomplete cycle inside its deadline window as in-progress and evaluates last completed cycle", () => {
      // Prior completed cycle (cycle-prev) finished 2 hours ago (healthy)
      const prevRuns: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        started_at: "2026-11-06T09:45:00Z",
        finished_at: "2026-11-06T10:00:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-prev", shard_id, expected_shards: 6 },
      }));

      // Current cycle (cycle-current) just finished shard 0 and 1 10 minutes ago (15m elapsed from start, well within 90m deadline)
      const currentRuns: IngestRunSnapshot[] = [0, 1].map((shard_id) => ({
        started_at: "2026-11-06T11:45:00Z",
        finished_at: "2026-11-06T11:50:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-current", shard_id, expected_shards: 6 },
      }));

      // now is 12:00:00 (15 min after current cycle started, within allowed window)
      const result = evaluateSourceHealth([...prevRuns, ...currentRuns], { maxFailuresInWindow: 1, staleAfterHours: 4, cycleDeadlineMinutes: 90 }, now);
      expect(result.status).toBe("healthy");
      // Evaluated the last COMPLETED cycle (cycle-prev at 10:00), not marking degraded as soon as shard 0/1 finish
      expect(result.lastSuccessAt).toBe("2026-11-06T10:00:00.000Z");
    });

    it("reports in_progress honestly when the only cycle in evidence is currently in-progress", () => {
      const currentRuns: IngestRunSnapshot[] = [0, 1].map((shard_id) => ({
        started_at: "2026-11-06T11:45:00Z",
        finished_at: "2026-11-06T11:50:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-only-inprogress", shard_id, expected_shards: 6 },
      }));

      const result = evaluateSourceHealth(currentRuns, { maxFailuresInWindow: 1, staleAfterHours: 4, cycleDeadlineMinutes: 90 }, now);
      expect(result.status).toBe("in_progress");
      expect(result.reason).toContain("in progress");
      expect(result.lastSuccessAt).toBeUndefined();
    });

    it("stays degraded when latest cycle is in progress but most recent finalized cycle failed (A success -> B failed -> C in-progress)", () => {
      // Cycle A: 06:00 - complete & healthy
      const cycleARuns: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        started_at: "2026-11-06T05:45:00Z",
        finished_at: "2026-11-06T06:00:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-A", shard_id, expected_shards: 6 },
      }));

      // Cycle B: 10:00 - finalized with failing shard
      const cycleBRuns: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        started_at: "2026-11-06T09:45:00Z",
        finished_at: "2026-11-06T10:00:00Z",
        status: shard_id === 2 ? "failed" : "success",
        coverage: { cycle_id: "cycle-B", shard_id, expected_shards: 6 },
      }));

      // Cycle C: 11:45 - in progress (shards 0 and 1 finished at 11:50, now is 12:00, within 90m deadline)
      const cycleCRuns: IngestRunSnapshot[] = [0, 1].map((shard_id) => ({
        started_at: "2026-11-06T11:45:00Z",
        finished_at: "2026-11-06T11:50:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-C", shard_id, expected_shards: 6 },
      }));

      const runs = [...cycleARuns, ...cycleBRuns, ...cycleCRuns];
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 4, cycleDeadlineMinutes: 90 }, now);
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("failing shard(s): 2");
      expect(result.lastFailureAt).toBe("2026-11-06T10:00:00.000Z");
    });

    it("reports degraded when an incomplete cycle exceeds its deadline window (overdue)", () => {
      // Cycle started at 09:00, shards 0 and 1 finished at 09:15, but remaining shards never arrived
      // With deadline 90 minutes, at 12:00 it is 180 minutes old (> 90m deadline)
      const runs: IngestRunSnapshot[] = [0, 1].map((shard_id) => ({
        started_at: "2026-11-06T09:00:00Z",
        finished_at: "2026-11-06T09:15:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-overdue", shard_id, expected_shards: 6 },
      }));

      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 4, cycleDeadlineMinutes: 90 }, now);
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("overdue");
      expect(result.reason).toContain("incomplete: expected 6 shards, received 2");
      expect(result.lastFailureAt).toBe("2026-11-06T09:15:00.000Z");
    });

    it("enforces 4-hour cadence staleness: healthy at 3h, degraded at 5h", () => {
      const policy4h = { maxFailuresInWindow: 1, staleAfterHours: 4 };

      // 3 hours old success (from 09:00 to 12:00) -> healthy
      const runsRecent: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        finished_at: "2026-11-06T09:00:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-3h", shard_id, expected_shards: 6 },
      }));
      const resRecent = evaluateSourceHealth(runsRecent, policy4h, now);
      expect(resRecent.status).toBe("healthy");

      // 5 hours old success (from 07:00 to 12:00) -> degraded
      const runsStale: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        finished_at: "2026-11-06T07:00:00Z",
        status: "success",
        coverage: { cycle_id: "cycle-5h", shard_id, expected_shards: 6 },
      }));
      const resStale = evaluateSourceHealth(runsStale, policy4h, now);
      expect(resStale.status).toBe("degraded");
      expect(resStale.reason).toContain("older than 4h");
    });

    it("reports degraded when any shard in the cycle fails", () => {
      const runs: IngestRunSnapshot[] = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
        finished_at: "2026-11-06T11:00:00Z",
        status: shard_id === 3 ? "failed" : "success",
        coverage: { cycle_id: "cycle-103", shard_id, expected_shards: 6 },
      }));
      const result = evaluateSourceHealth(runs, policy, now);
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("failing shard(s): 3");
    });

    it("extracts coverage metadata from per_source_counts.coverage when top-level coverage is absent", () => {
      const runs: IngestRunSnapshot[] = [0, 1].map((shard_id) => ({
        finished_at: "2026-11-06T11:00:00Z",
        status: "success",
        per_source_counts: {
          stripe: 5,
          coverage: { cycle_id: "cycle-psc", shard_id, expected_shards: 2 },
        },
      }));
      const result = evaluateSourceHealth(runs, policy, now);
      expect(result.status).toBe("healthy");
      expect(result.lastSuccessAt).toBe("2026-11-06T11:00:00.000Z");
    });

    it("allows a successful retry of a previously failed shard in the same cycle", () => {
      const runs: IngestRunSnapshot[] = [
        { finished_at: "2026-11-06T11:00:00Z", status: "success", coverage: { cycle_id: "c-retry", shard_id: 0, expected_shards: 2 } },
        { finished_at: "2026-11-06T11:00:00Z", status: "failed", coverage: { cycle_id: "c-retry", shard_id: 1, expected_shards: 2 } },
        { finished_at: "2026-11-06T11:05:00Z", status: "success", coverage: { cycle_id: "c-retry", shard_id: 1, expected_shards: 2 } },
      ];
      const result = evaluateSourceHealth(runs, policy, now);
      expect(result.status).toBe("healthy");
      expect(result.lastSuccessAt).toBe("2026-11-06T11:05:00.000Z");
    });

    it("a light cycle that declares the two shards it covers is complete, not overdue (the 2026-12-09 shape)", () => {
      const runs: IngestRunSnapshot[] = [4, 5].map((shard_id) => ({
        started_at: "2026-12-09T12:47:00Z",
        finished_at: "2026-12-09T15:10:00Z",
        status: "warning",
        coverage: { cycle_id: "48305295799-1", shard_id, expected_shards: 2, covered_shards: [4, 5] },
      }));
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 12, cycleDeadlineMinutes: 90 }, "2026-12-09T18:08:00.000Z");
      expect(result.status).toBe("healthy");
    });

    it("a full run that declares twelve shards and delivers ten is still overdue and incomplete", () => {
      const all = Array.from({ length: 12 }, (_, i) => i);
      const runs: IngestRunSnapshot[] = all.slice(0, 10).map((shard_id) => ({
        started_at: "2026-12-09T20:00:00Z",
        finished_at: "2026-12-09T21:00:00Z",
        status: "warning",
        coverage: { cycle_id: "cycle-full-short", shard_id, expected_shards: 12, covered_shards: all },
      }));
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 12, cycleDeadlineMinutes: 90 }, "2026-12-09T23:00:00.000Z");
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("expected 12 shards, received 10");
      expect(result.reason).toContain("missing shard(s): 10, 11");
    });

    it("a failed shard inside a declared light cycle is still degraded", () => {
      const runs: IngestRunSnapshot[] = [
        { finished_at: "2026-12-09T15:10:00Z", status: "warning", coverage: { cycle_id: "c-light-fail", shard_id: 4, expected_shards: 2, covered_shards: [4, 5] } },
        { finished_at: "2026-12-09T15:11:00Z", status: "failed", coverage: { cycle_id: "c-light-fail", shard_id: 5, expected_shards: 2, covered_shards: [4, 5] } },
      ];
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 12 }, "2026-12-09T18:08:00.000Z");
      expect(result.status).toBe("degraded");
      expect(result.reason).toContain("failing shard(s): 5");
    });

    it("counts only the failures since the newest success: one bad cycle after a good one is one", () => {
      const pair = (id: string, at: string, status: string) =>
        [0, 1].map((shard_id) => ({
          started_at: at,
          finished_at: at,
          status,
          coverage: { cycle_id: id, shard_id, expected_shards: 2 },
        })) as IngestRunSnapshot[];
      const runs = [
        ...pair("cycle-old-fail", "2026-11-06T06:00:00Z", "failed"),
        ...pair("cycle-middle-ok", "2026-11-06T08:00:00Z", "success"),
        ...pair("cycle-new-fail", "2026-11-06T10:00:00Z", "failed"),
      ];
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 4 }, "2026-11-06T10:30:00.000Z");
      expect(result.status).toBe("degraded");
      expect(result.consecutiveFailures).toBe(1);
    });

    it("counts consecutive failures, so a recovered pipeline stops being reported as failing", () => {
      const cycle = (id: string, at: string, status: string) =>
        [0, 1].map((shard_id) => ({
          started_at: at,
          finished_at: at,
          status,
          coverage: { cycle_id: id, shard_id, expected_shards: 2 },
        })) as IngestRunSnapshot[];
      const runs = [
        ...cycle("old-fail-1", "2026-11-06T06:00:00Z", "failed"),
        ...cycle("old-fail-2", "2026-11-06T08:00:00Z", "failed"),
        ...cycle("new-ok", "2026-11-06T10:00:00Z", "success"),
      ];
      const result = evaluateSourceHealth(runs, { maxFailuresInWindow: 1, staleAfterHours: 4 }, "2026-11-06T10:30:00.000Z");
      expect(result.status).toBe("healthy");
    });
  });
});

describe("run coverage a run records about itself", () => {
  it("keeps the full-run claim when no subset was declared", () => {
    expect(buildRunCoverage({ cycleId: "c", shardId: 3, totalShards: 12, isScheduledRun: true })).toMatchObject({
      cycle_id: "c", shard_id: 3, expected_shards: 12, total_shards_in_cycle: 12,
    });
    expect(buildRunCoverage({ cycleId: "c", shardId: null, totalShards: null, isScheduledRun: false })).toMatchObject({
      cycle_id: "c", shard_id: 0, expected_shards: 1, total_shards_in_cycle: 1,
    });
  });

  it("declares the light subset as the cycle's own scope", () => {
    expect(buildRunCoverage({ cycleId: "c", shardId: 5, totalShards: 12, isScheduledRun: true, coveredShards: [5, 4] })).toMatchObject({
      cycle_id: "c", shard_id: 5, expected_shards: 2, covered_shards: [4, 5], total_shards_in_cycle: 12,
    });
  });

  it("drops shard ids outside the total and ignores a fully invalid list", () => {
    expect(buildRunCoverage({ cycleId: "c", shardId: 0, totalShards: 12, isScheduledRun: true, coveredShards: [12, 99] })).toMatchObject({
      cycle_id: "c", shard_id: 0, expected_shards: 12, total_shards_in_cycle: 12,
    });
  });
});

describe("a gap is not a failure: incomplete cycles report in their own words", () => {
  const policy = { maxFailuresInWindow: 3, staleAfterHours: 24 };
  const nowIso = "2026-12-12T05:15:00.000Z";

  // A dispatch cancelled two seconds after creation never starts a job and writes no ingest_runs row, so the check
  // sees a cycle with missing shards rather than a cancelled run. Four such cycles past the 90-minute deadline were
  // counted as four failures on 2026-12-12 ("intermittent: 4 of the last 6 cycles failed") when nothing had failed.
  const at = (hourOffsetFromNow: number) =>
    new Date(Date.parse(nowIso) - hourOffsetFromNow * 60 * 60 * 1000).toISOString();
  // A cycle that never finished: it declared 2 shards and only one wrote a row.
  const gapCycle = (id: string, hoursAgo: number) =>
    [{ started_at: at(hoursAgo), finished_at: at(hoursAgo), status: "success", coverage: { cycle_id: id, shard_id: 0, expected_shards: 2 } }];
  // A cycle that finished: both shards present.
  const wholeCycle = (id: string, hoursAgo: number) =>
    [0, 1].map((shard_id) => ({
      started_at: at(hoursAgo),
      finished_at: at(hoursAgo),
      status: "success",
      coverage: { cycle_id: id, shard_id, expected_shards: 2 },
    }));
  const failedCycle = (id: string, hoursAgo: number) =>
    [0, 1].map((shard_id) => ({
      started_at: at(hoursAgo),
      finished_at: at(hoursAgo),
      status: "failed",
      coverage: { cycle_id: id, shard_id, expected_shards: 2 },
    }));

  it("says the cycles did not complete, and does not call them failed", () => {
    // newest first: healthy, then four gaps, then a healthy one
    const runs = [
      ...wholeCycle("ok-new", 1),
      ...gapCycle("gap-1", 2),
      ...gapCycle("gap-2", 3),
      ...gapCycle("gap-3", 4),
      ...gapCycle("gap-4", 5),
      ...wholeCycle("ok-old", 6),
    ];
    const result = evaluateSourceHealth(runs, policy, nowIso);
    expect(result.status).not.toBe("degraded");
    expect(result.reason ?? "").not.toContain("cycles failed");
  });

  it("alerts when the gaps are sustained: no complete success for longer than staleAfterHours", () => {
    // Every cycle a gap, and the last complete success is well past the 24h stale window: a chronic outage wearing a
    // quiet week's clothes must not read as amber forever.
    const runs = [
      ...gapCycle("gap-1", 30),
      ...gapCycle("gap-2", 31),
      ...gapCycle("gap-3", 32),
      ...gapCycle("gap-4", 33),
      ...wholeCycle("ok-old", 40),
    ];
    const result = evaluateSourceHealth(runs, policy, nowIso);
    expect(result.status).toBe("degraded");
    expect(result.reason ?? "").toContain("Last success is older than");
  });

  it("still reports degraded when a shard actually failed", () => {
    const runs = [
      ...wholeCycle("ok-new", 1),
      ...failedCycle("bad-1", 2),
      ...failedCycle("bad-2", 3),
      ...failedCycle("bad-3", 4),
      ...failedCycle("bad-4", 5),
      ...wholeCycle("ok-old", 6),
    ];
    const result = evaluateSourceHealth(runs, policy, nowIso);
    expect(result.status).toBe("degraded");
    expect(result.reason ?? "").toContain("failed");
  });
});

describe("intermittent failures: a flap the consecutive rule cannot see", () => {
  const flapPolicy = { maxFailuresInWindow: 3, staleAfterHours: 24 };
  const nowFlap = "2026-11-06T12:00:00.000Z";
  // oldest first; the array is ordered newest-first for evaluateSourceHealth
  const runsFor = (statuses: string[]) =>
    statuses.map((status, i) => ({
      started_at: new Date(Date.parse("2026-11-06T00:00:00Z") + i * 60 * 60 * 1000).toISOString(),
      finished_at: new Date(Date.parse("2026-11-06T00:30:00Z") + i * 60 * 60 * 1000).toISOString(),
      status,
    })).reverse();

  it("reports degraded when the newest cycle is healthy but the window keeps failing", () => {
    // oldest -> newest: f f f s f s
    const result = evaluateSourceHealth(runsFor(["failed", "failed", "failed", "success", "failed", "success"]), flapPolicy, nowFlap);
    expect(result.status).toBe("degraded");
    expect(result.reason).toBe("intermittent: 4 of the last 6 cycles failed");
    expect(result.consecutiveFailures).toBe(0);
    expect(result.failureWindowCycles).toBe(6);
  });

  it("recovers on its own once the failures age out of the window", () => {
    // the same flap, then six quiet cycles
    const statuses = ["failed", "failed", "failed", "success", "failed", "success", ...Array(6).fill("success")];
    const result = evaluateSourceHealth(runsFor(statuses), flapPolicy, nowFlap);
    expect(result.status).toBe("healthy");
  });

  it("still reports degraded for three consecutive failures", () => {
    const result = evaluateSourceHealth(runsFor(["success", "success", "failed", "failed", "failed"]), flapPolicy, nowFlap);
    expect(result.status).toBe("degraded");
    expect(result.consecutiveFailures).toBe(3);
    expect(result.reason).not.toContain("intermittent");
  });

  it("applies its own floor of two when maxFailuresInWindow is 1", () => {
    // maxFailuresInWindow 1 is what the worker alert path passes. One failure inside the window is the consecutive
    // rule's business; the intermittent rule waits for a second one.
    const floorPolicy = { maxFailuresInWindow: 1, staleAfterHours: 24 };
    // oldest -> newest: f s f s s s
    const result = evaluateSourceHealth(runsFor(["failed", "success", "failed", "success", "success", "success"]), floorPolicy, nowFlap);
    expect(result.status).toBe("degraded");
    expect(result.reason).toBe("intermittent: 2 of the last 6 cycles failed");
    expect(result.consecutiveFailures).toBe(0);
  });

  it("stays healthy on a single failure in the window even at maxFailuresInWindow 1", () => {
    const floorPolicy = { maxFailuresInWindow: 1, staleAfterHours: 24 };
    // oldest -> newest: s s f s s s
    const result = evaluateSourceHealth(runsFor(["success", "success", "failed", "success", "success", "success"]), floorPolicy, nowFlap);
    expect(result.status).toBe("healthy");
  });

  it("does not call a source intermittent on a history shorter than the window", () => {
    const floorPolicy = { maxFailuresInWindow: 1, staleAfterHours: 4 };
    const runs = [
      { started_at: "2026-11-06T08:00:00Z", finished_at: "2026-11-06T08:00:00Z", status: "failed" },
      { started_at: "2026-11-06T09:00:00Z", finished_at: "2026-11-06T09:00:00Z", status: "failed" },
      { started_at: "2026-11-06T10:00:00Z", finished_at: "2026-11-06T10:00:00Z", status: "success" },
    ] as IngestRunSnapshot[];
    const result = evaluateSourceHealth(runs, floorPolicy, "2026-11-06T10:30:00.000Z");
    expect(result.status).toBe("healthy");
  });

  it("does not alert on a single isolated failure", () => {
    const result = evaluateSourceHealth(runsFor(["success", "success", "failed", "success", "success", "success"]), flapPolicy, nowFlap);
    expect(result.status).toBe("healthy");
  });
});

describe("a light run declares what it set out to cover", () => {
  const lightRun = (shardId: number, coveredShards?: number[]) => ({
    finished_at: "2026-11-06T10:00:00Z",
    status: "success",
    per_source_counts: {
      coverage: buildRunCoverage({
        cycleId: "cycle-light",
        shardId,
        totalShards: 4,
        isScheduledRun: true,
        ...(coveredShards ? { coveredShards } : {}),
      }),
    },
  });

  it("declares the two shards a light run covers, not the whole set", () => {
    const coverage = buildRunCoverage({
      cycleId: "cycle-light",
      shardId: 0,
      totalShards: 4,
      isScheduledRun: true,
      coveredShards: [0, 1],
    });
    expect(coverage.expected_shards).toBe(2);
  });

  it("reads as healthy to the gate when the light run recorded both of its shards", () => {
    const result = evaluateSourceHealth([lightRun(0, [0, 1]), lightRun(1, [0, 1])], policy, now);
    expect(result.status).toBe("healthy");
  });

  it("is the bug we are fixing: an undeclared light run reads as an incomplete cycle", () => {
    const result = evaluateSourceHealth([lightRun(0), lightRun(1)], policy, now);
    expect(result.status).not.toBe("healthy");
  });
});

describe("coverage records what a fire actually covered, and what that costs", () => {
  // Measured mean shard time, 38 rows 10-12 Dec 2026. The estimate is named as an estimate so a dashboard
  // cannot read it as a promise; the freshness number is stated so nobody has to derive it from a shard count.
  const started = "2026-12-12T06:00:00.000Z";

  it("a one-shard fire of twelve says what is left and when the cycle lands", () => {
    const cov = buildRunCoverage({
      cycleId: "cycle-1", shardId: 3, totalShards: 12, isScheduledRun: true,
      coveredShards: [3], shardStartedAt: started, shardComplete: true,
    });
    expect(cov.shard_id).toBe(3);
    expect(cov.expected_shards).toBe(1); // this fire's own claim
    expect(cov.total_shards_in_cycle).toBe(12); // the machine's, which is what freshness is measured against
    expect(cov.shards_remaining).toBe(11);
    // 11 shards x 64.1 min = 705.1 min after the fire started
    expect(cov.cycle_completes_at_estimate).toBe(new Date(Date.parse(started) + 11 * 64.1 * 60_000).toISOString());
    expect(cov.board_freshness_hours_estimate).toBeCloseTo(12.8, 1);
    expect(cov.shard_started_at).toBe(started);
  });

  it("counts only the shards that finished, so the row a fire writes when it starts still reads twelve", () => {
    // The same fire, written when it starts: it has covered shard 3 and finished nothing. The counter is completions
    // (28 Dec 2026), and a start row that claimed coverage for work in flight is what made a deadline-bound pipeline
    // report a complete cycle with nothing covered.
    const atStart = buildRunCoverage({
      cycleId: "cycle-1b", shardId: 3, totalShards: 12, isScheduledRun: true,
      coveredShards: [3], shardStartedAt: started,
    });
    expect(atStart.covered_shards).toEqual([3]);
    expect(atStart.completed_shards).toEqual([]);
    expect(atStart.shards_completed).toBe(0);
    expect(atStart.shards_remaining).toBe(12);
  });

  it("does not advance for a fire that stopped on the deadline", () => {
    const stopped = buildRunCoverage({
      cycleId: "cycle-1c", shardId: 3, totalShards: 12, isScheduledRun: true,
      coveredShards: [3], shardStartedAt: started, shardComplete: false,
    });
    expect(stopped.covered_shards).toEqual([3]);
    expect(stopped.completed_shards).toEqual([]);
    expect(stopped.shards_remaining).toBe(12);
  });

  it("a full fire has nothing left to run and still states the freshness it buys", () => {
    const cov = buildRunCoverage({
      cycleId: "cycle-2", shardId: null, totalShards: 12, isScheduledRun: true,
      coveredShards: null, shardStartedAt: started,
    });
    expect(cov.shards_remaining).toBe(0);
    expect(cov.cycle_completes_at_estimate).toBe(new Date(Date.parse(started)).toISOString());
    expect(cov.board_freshness_hours_estimate).toBeCloseTo(12.8, 1);
  });

  it("never invents a completion time it was not given a start for", () => {
    const cov = buildRunCoverage({ cycleId: "cycle-3", shardId: 1, totalShards: 12, isScheduledRun: true, coveredShards: [1] });
    expect(cov.cycle_completes_at_estimate).toBeNull();
    expect(cov.board_freshness_hours_estimate).toBeCloseTo(12.8, 1);
  });
});

/**
 * The row a run writes when it starts (13 Dec 2026).
 *
 * ingest_runs used to be written only at the end, so "no run has recorded" and "no run is happening" looked identical:
 * a run that was writing tens of thousands of rows was invisible for its whole hour. The start row fixes that, and the
 * thing that must not break is the health gate reading it as a shard that reported.
 */
describe("an in-flight run is not a shard that reported", () => {
  const cycle = (shardId: number, status: string, finishedAt: string | null, extra: Record<string, unknown> = {}) => ({
    started_at: finishedAt ?? "2026-11-06T10:00:00Z",
    finished_at: finishedAt,
    status,
    per_source_counts: { coverage: { cycle_id: "cycle-1", shard_id: shardId, expected_shards: 2, ...extra } },
  });

  it("does not make a two-shard cycle complete", () => {
    const result = evaluateSourceHealth(
      [cycle(0, "success", "2026-11-06T10:30:00Z"), cycle(1, "running", null, { in_flight: true })],
      { ...policy, cycleDeadlineMinutes: 180 },
      now
    );
    expect(result.status).not.toBe("healthy");
    expect(String(result.reason || "")).toMatch(/shard|incomplete|missing/i);
  });

  it("is not counted as a failed shard", () => {
    const result = evaluateSourceHealth(
      [cycle(0, "success", "2026-11-06T10:30:00Z"), cycle(1, "running", null, { in_flight: true })],
      { ...policy, cycleDeadlineMinutes: 180 },
      now
    );
    expect(String(result.reason || "")).not.toMatch(/failed shard/i);
  });

  it("changes nothing once the run finishes and the same row says success", () => {
    const result = evaluateSourceHealth(
      [cycle(0, "success", "2026-11-06T10:30:00Z"), cycle(1, "success", "2026-11-06T11:00:00Z")],
      { ...policy, cycleDeadlineMinutes: 180 },
      now
    );
    expect(result.status).toBe("healthy");
  });

  it("reports in progress, not healthy and not a crash, when every row in the window is in flight", () => {
    const result = evaluateSourceHealth([cycle(0, "running", null, { in_flight: true })], policy, now);
    expect(result.status).toBe("in_progress");
    expect(result.lastSuccessAt).toBeUndefined();
  });
});
