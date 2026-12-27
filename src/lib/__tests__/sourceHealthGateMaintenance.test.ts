/**
 * A maintenance sub-step's failure is a notice, not a verdict (27 Dec 2026).
 *
 * The retention cron rebuilds one bloated index a week and logs the outcome to cron_run_logs as reindex_maintenance,
 * treating a failure there as non-fatal. The gate read that row as a degradation and returned before it judged a single
 * board, so from 20 Dec the source-health check was red on its own housekeeping and the boards went unreported. The
 * cells below hold both halves of the fix: the maintenance failure no longer fails the verdict, and the board
 * judgement still speaks - including its alert - when one has failed.
 */
import { describe, expect, it } from "vitest";
import { decideSourceHealthGate, splitMaintenanceFailures } from "@/lib/observability/sourceHealthGate";
import type { BlockedBoardsReading, CronRunReading } from "@/lib/observability/sourceHealth";

const healthyFreshness = {
  status: "healthy",
  staleSources: [],
  neverSeenSources: [],
  unknownSources: [],
  insufficientEvidenceSources: [],
} as any;

function cronFailures(failures: { jobType: string; startedAt: string; error?: string }[]): CronRunReading {
  // `staleJobTypes` and `unknownCadenceJobTypes` became required on CronRunReading in #3374, after this branch was
  // cut. Empty is the honest value here: the fixture models a run whose failures are all present-tense, so it has no
  // stale job type and no job type without a declared cadence to report.
  return {
    status: "failed",
    failures,
    olderFailures: [],
    jobTypesRead: 4,
    newestAt: failures[0]?.startedAt ?? null,
    missingJobTypes: [],
    staleJobTypes: [],
    unknownCadenceJobTypes: [],
  };
}

const REINDEX = { jobType: "reindex_maintenance", startedAt: "2026-12-20T22:42:35.659Z", error: "canceling statement due to statement timeout" };

describe("the split", () => {
  it("removes a maintenance failure from the judgement and keeps the rest", () => {
    const { pruned, maintenance } = splitMaintenanceFailures(
      cronFailures([REINDEX, { jobType: "retention", startedAt: "2026-12-26T22:41:00.000Z" }])
    );
    expect(maintenance.map((m) => m.jobType)).toEqual(["reindex_maintenance"]);
    expect(pruned?.failures.map((f) => f.jobType)).toEqual(["retention"]);
    expect(pruned?.status).toBe("failed");
  });

  it("leaves a reading with no maintenance failure untouched", () => {
    const reading = cronFailures([{ jobType: "retention", startedAt: "2026-12-26T22:41:00.000Z" }]);
    const { pruned, maintenance } = splitMaintenanceFailures(reading);
    expect(maintenance).toEqual([]);
    expect(pruned).toBe(reading);
  });
});

describe("the verdict", () => {
  it("does not fail on a maintenance failure alone, and says so in a notice", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      cronRuns: cronFailures([REINDEX]),
    });
    expect(decision.exitCode).toBe(0);
    expect(decision.alert).toBeUndefined();
    expect(String(decision.notice)).toContain("reindex_maintenance");
    expect(String(decision.notice)).toContain("not a verdict");
  });

  it("still fails on a cron failure that is not maintenance", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      cronRuns: cronFailures([{ jobType: "retention", startedAt: "2026-12-26T22:41:00.000Z" }]),
    });
    expect(decision.exitCode).toBe(1);
    expect(decision.error).toContain("[SOURCE-HEALTH-ALERT]");
  });
});

describe("the boards still speak", () => {
  it("still names the boards when a maintenance failure is present", () => {
    // The half that matters: not merely "the verdict is not failed" but "the judgement still named the boards". Since
    // the owner's 28 Dec 2026 ruling a refusal is a notice, not an alert - so the notice must carry both facts at once.
    const blocked: BlockedBoardsReading = {
      status: "blocked",
      count: 2,
      boards: [
        { name: "Internet Research Bureau", type: "wpjobs", reason: "HTTP error 403" },
        { name: "Salary Hero", type: "wpjobs", reason: "HTTP error 403" },
      ],
      cycleId: "51718846903-1",
      asOf: "2026-12-26T00:59:43.000Z",
    } as any;
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      cronRuns: cronFailures([REINDEX]),
      blockedBoards: blocked,
    });
    expect(decision.exitCode).toBe(0);
    expect(decision.alert).toBeUndefined();
    expect((decision.warnings ?? []).join(" ")).toContain("Internet Research Bureau");
    expect(String(decision.notice)).toContain("reindex_maintenance");
  });

  it("names both when a judgement cron failure and a maintenance one are present", () => {
    const decision = decideSourceHealthGate({
      health: { status: "healthy" },
      freshness: healthyFreshness,
      cronRuns: cronFailures([REINDEX, { jobType: "retention", startedAt: "2026-12-26T22:41:00.000Z" }]),
    });
    expect(decision.exitCode).toBe(1);
    expect(String(decision.error)).toContain("retention");
    expect(String(decision.error)).not.toContain("reindex_maintenance");
    expect(String(decision.notice)).toContain("reindex_maintenance");
  });
});
