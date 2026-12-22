import { describe, expect, it } from "vitest";
import { isStaleRunningRow, partitionRunningRows, STALE_RUN_MINUTES, RUN_JOB_TIMEOUT_MINUTES } from "../staleRun";

/**
 * Two readers ask "is a run in progress": the source-health gate and `backfill-scoring-inputs.yml`. Before 21 Dec each
 * answered differently - the gate called every `running` row live for ever, and the backfill refused to start on any of
 * them - so one run killed at its timeout blocked the backfill until something else closed the row.
 */
const NOW = new Date("2026-12-21T16:00:00.000Z");
const startedMinutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

describe("when a running row stops being evidence of work in progress", () => {
  it("bounds at the job timeout plus a margin, not the in-code deadline", () => {
    // The job gets 120 minutes and the code stops starting sources at 100. A run at 121 minutes is alive.
    expect(RUN_JOB_TIMEOUT_MINUTES).toBe(120);
    expect(STALE_RUN_MINUTES).toBeGreaterThan(RUN_JOB_TIMEOUT_MINUTES);
  });

  it("does not call a 121-minute run stale", () => {
    expect(isStaleRunningRow({ status: "running", started_at: startedMinutesAgo(121) }, NOW)).toBe(false);
  });

  it("calls a run past the bound stale", () => {
    expect(isStaleRunningRow({ status: "running", started_at: startedMinutesAgo(STALE_RUN_MINUTES + 5) }, NOW)).toBe(true);
  });

  it("never calls a finished row stale, whatever its age", () => {
    expect(
      isStaleRunningRow({ status: "running", started_at: startedMinutesAgo(600), finished_at: startedMinutesAgo(1) }, NOW)
    ).toBe(false);
  });

  it("does not call a row stale on an unparseable start", () => {
    // It cannot be shown to be old, and guessing is the same error as calling a slow board dead.
    expect(isStaleRunningRow({ status: "running", started_at: "not-a-date" }, NOW)).toBe(false);
    expect(isStaleRunningRow({ status: "running" }, NOW)).toBe(false);
  });

  it("ignores rows that are not running at all", () => {
    expect(isStaleRunningRow({ status: "success", started_at: startedMinutesAgo(600) }, NOW)).toBe(false);
    expect(isStaleRunningRow(null, NOW)).toBe(false);
  });

  it("partitions a mixed window into live and stale", () => {
    const { live, stale } = partitionRunningRows(
      [
        { status: "running", started_at: startedMinutesAgo(10) },
        { status: "running", started_at: startedMinutesAgo(400) },
        { status: "warning", started_at: startedMinutesAgo(20) },
      ],
      NOW
    );
    expect(live.map((r: any) => r.started_at)).toEqual([startedMinutesAgo(10), startedMinutesAgo(20)]);
    expect(stale.map((r: any) => r.started_at)).toEqual([startedMinutesAgo(400)]);
  });
});
