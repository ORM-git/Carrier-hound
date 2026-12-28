import { describe, expect, it } from "vitest";
import { decideSourceHealthGate } from "@/lib/observability/sourceHealthGate";
import {
  evaluateCronRuns,

  type CronRunRow,
  type SourceFreshnessResult,
  type SourceHealthResult,
} from "@/lib/observability/sourceHealth";

/**
 * `cron_run_logs` is written by every retention job and was read by nobody: neither the gate nor the script mentioned
 * it, so a failed cron row did nothing at all - no exit code, no job name, no alert. These cells pin the reader.
 *
 * Live shape on 21 Dec: one fire writes four rows at the same `started_at` - reindex_maintenance, retention_purge,
 * job_archival, change_history_purge. reindex_maintenance failed at 20 Dec 22:42 with a statement timeout while the
 * other three succeeded.
 */
const NOW = "2026-12-21T12:00:00.000Z";
const WINDOW_START = "2026-12-14T12:00:00.000Z";

function row(over: Partial<CronRunRow> = {}): CronRunRow {
  return { job_type: "retention_purge", status: "success", started_at: "2026-12-20T17:12:00.000Z", completed_at: "2026-12-20T17:14:00.000Z", ...over };
}

function freshness(over: Partial<SourceFreshnessResult> = {}): SourceFreshnessResult {
  return { status: "healthy", referenceTime: NOW, staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [], ...over };
}
function health(over: Partial<SourceHealthResult> = {}): SourceHealthResult {
  return { status: "healthy", ...over };
}

describe("cron run logs: the table nothing read", () => {
  it("a failed row exits 1 and names the job and its timestamp", () => {
    const reading = evaluateCronRuns(
      [
        row({ job_type: "job_archival", status: "failed", error_message: "canceling statement due to statement timeout" }),
        row({ job_type: "retention_purge", status: "success" }),
      ],
      { now: NOW, windowStart: WINDOW_START }
    );
    expect(reading.status).toBe("failed");
    expect(reading.failures).toEqual([
      { jobType: "job_archival", startedAt: "2026-12-20T17:12:00.000Z", error: "canceling statement due to statement timeout" },
    ]);
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.alert?.summary).toContain("job_archival");
    expect(d.alert?.summary).toContain("2026-12-20T17:12:00.000Z");
  });

  it("a fresh success does not fail the gate", () => {
    const reading = evaluateCronRuns([row({ job_type: "retention_purge" }), row({ job_type: "job_archival" })], {
      now: NOW,
      windowStart: WINDOW_START,
    });
    expect(reading.status).toBe("ok");
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(0);
  });

  it("an unreadable table says unknown, with its reason, rather than green", () => {
    const reading = evaluateCronRuns(null, { now: NOW, windowStart: WINDOW_START, readError: "permission denied for table cron_run_logs" });
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toContain("permission denied");
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(0);
    expect(d.notice).toContain("cron run logs: unknown");
    expect(d.message).toContain("unknown");
  });

  it("an empty window says unknown and dates the newest row it can see", () => {
    const reading = evaluateCronRuns([], { now: NOW, windowStart: WINDOW_START, newestAnywhere: "2026-11-02T00:00:00.000Z" });
    expect(reading.status).toBe("unknown");
    expect(reading.reason).toContain("2026-11-02T00:00:00.000Z");
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(0);
    expect(d.notice).toContain("not evidence that the cron jobs ran");
  });

  it("a job that has not run inside the window is unknown, not a success", () => {
    const reading = evaluateCronRuns([row({ job_type: "retention_purge" })], {
      now: NOW,
      windowStart: WINDOW_START,
      knownJobTypes: [
        { jobType: "retention_purge", newestAt: "2026-12-20T17:12:00.000Z" },
        { jobType: "job_archival", newestAt: "2026-11-02T00:00:00.000Z" },
      ],
    });
    expect(reading.status).toBe("unknown");
    expect(reading.missingJobTypes).toEqual([{ jobType: "job_archival", newestAt: "2026-11-02T00:00:00.000Z" }]);
    expect(reading.reason).toContain("job_archival");
  });

  it("a superseded failure is named, and does not degrade the gate on every read", () => {
    const reading = evaluateCronRuns(
      [
        row({ job_type: "reindex_maintenance", status: "success", started_at: "2026-12-20T17:12:00.000Z" }),
        row({ job_type: "reindex_maintenance", status: "failed", started_at: "2026-12-15T08:44:00.000Z" }),
      ],
      { now: NOW, windowStart: WINDOW_START }
    );
    expect(reading.status).toBe("ok");
    expect(reading.olderFailures).toEqual([{ jobType: "reindex_maintenance", startedAt: "2026-12-15T08:44:00.000Z" }]);
  });

  it("a cron failure beside a clean ingest still fails, and names the cron side", () => {
    const reading = evaluateCronRuns([row({ job_type: "change_history_purge", status: "failed" })], { now: NOW, windowStart: WINDOW_START });
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.summary).toContain("cron job(s) failed");
    expect(d.alert?.summary).toContain("change_history_purge");
  });

  it("a maintenance sub-step beside a blocked cycle is two notices, and the gate is green", () => {
    const cron = evaluateCronRuns([row({ job_type: "reindex_maintenance", status: "failed" })], { now: NOW, windowStart: WINDOW_START });
    const d = decideSourceHealthGate({
      health: health(),
      freshness: freshness(),
      cronRuns: cron,
      blockedBoards: {
        status: "blocked",
        count: 56,
        boards: [{ name: "Carbon Health", type: "rippling", reason: "403" }],
        rowsWithoutAnswer: 0,
        rowsWithAnswer: 3,
        cycleId: "50738350108-1",
        asOf: "2026-12-21T11:44:00.000Z",
      },
    });
    // Agent decision, 28 Dec 2026: neither a refusal nor a maintenance sub-step fails the run, so both are named and the
    // gate is green. The boards still speak - in the warning, beside the maintenance notice rather than instead of it.
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect((d.warnings ?? []).join(" ")).toContain("56 board(s) were turned away by a bot challenge");
    expect(d.notice).toContain("maintenance sub-step failed, not a verdict");
    expect(d.notice).toContain("reindex_maintenance");
    // Nothing reads the maintenance row as a cron failure any more.
    expect(String(d.notice)).not.toContain("cron job(s) failed");
  });

  it("a maintenance sub-step alone does not fail the gate, and is reported as a notice", () => {
    const cron = evaluateCronRuns([row({ job_type: "reindex_maintenance", status: "failed" })], { now: NOW, windowStart: WINDOW_START });
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: cron });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.notice).toContain("maintenance sub-step failed, not a verdict");
    expect(d.notice).toContain("reindex_maintenance");
  });

  // Cadence (23 Dec 2026): a row is judged against its own job's interval, not against the seven-day window. The
  // dangerous direction is a success: inside the window a dead daily job reads `ok` for a week.
  it("a weekly job's row six days old is inside its cadence and still current", () => {
    const reading = evaluateCronRuns(
      [row({ job_type: "retention_purge", status: "success", started_at: "2026-12-15T12:00:00.000Z" })],
      { now: NOW, windowStart: WINDOW_START }
    );
    expect(reading.status).toBe("ok");
    expect(reading.staleJobTypes).toEqual([]);
  });

  it("a daily job whose newest success is six days old is not ok", () => {
    const reading = evaluateCronRuns(
      [row({ job_type: "retention_purge", status: "success", started_at: "2026-12-15T12:00:00.000Z" })],
      { now: NOW, windowStart: WINDOW_START, cadenceMinutes: { retention_purge: 24 * 60 } }
    );
    expect(reading.status).toBe("stale");
    expect(reading.failures).toEqual([]);
    expect(reading.staleJobTypes).toEqual([
      { jobType: "retention_purge", newestAt: "2026-12-15T12:00:00.000Z", status: "success", cadenceMinutes: 24 * 60 },
    ]);
  });

  it("a failure older than its own cadence is stale, not a standing failure", () => {
    const reading = evaluateCronRuns(
      [row({ job_type: "reindex_maintenance", status: "failed", started_at: "2026-12-15T12:00:00.000Z" })],
      { now: NOW, windowStart: WINDOW_START, cadenceMinutes: { reindex_maintenance: 24 * 60 } }
    );
    expect(reading.status).toBe("stale");
    expect(reading.failures).toEqual([]);
    expect(reading.staleJobTypes[0].status).toBe("failed");
  });

  it("a job type with no cadence on record says so instead of inheriting the window", () => {
    const reading = evaluateCronRuns(
      [row({ job_type: "some_new_cron", status: "success", started_at: "2026-12-20T17:12:00.000Z" })],
      { now: NOW, windowStart: WINDOW_START }
    );
    expect(reading.unknownCadenceJobTypes).toEqual(["some_new_cron"]);
    expect(reading.staleJobTypes).toEqual([]);
  });

  it("a stale cron row is neither a pass nor a failure, and the gate says which job and when", () => {
    const reading = evaluateCronRuns(
      [row({ job_type: "retention_purge", status: "success", started_at: "2026-12-15T12:00:00.000Z" })],
      { now: NOW, windowStart: WINDOW_START, cadenceMinutes: { retention_purge: 24 * 60 } }
    );
    const d = decideSourceHealthGate({ health: health(), freshness: freshness(), cronRuns: reading });
    expect(d.exitCode).toBe(2);
    expect(d.error).toContain("not run inside their cadence");
    expect(d.error).toContain("retention_purge (newest 2026-12-15T12:00:00.000Z, success, expected every 24h)");
  });
});
