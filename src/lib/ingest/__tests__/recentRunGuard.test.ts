import { describe, expect, it } from "vitest";
import {
  countsAsIngestWork,
  decideRecentRunSkip,
  isCandidateRun,
  recentRunSince,
  runsWithinWindow,
  type GuardJob,
  type GuardWorkflowRun,
} from "../recentRunGuard";

const run = (id: number, status: string, conclusion: string | null, created_at = "2026-12-13T08:00:00Z"): GuardWorkflowRun => ({
  id,
  status,
  conclusion,
  created_at,
});

const job = (name: string, status: string, conclusion: string | null): GuardJob => ({ name, status, conclusion });

const ingestRunning = job("Ingest Jobs (Shard 3 of 12)", "in_progress", null);
const ingestGreen = job("Ingest Jobs (Shard 3 of 12)", "completed", "success");
const ingestRed = job("Ingest Jobs (Shard 3 of 12)", "completed", "failure");

describe("the guard's candidate filter, as the inline --jq has it", () => {
  it("never counts the run that is asking", () => {
    expect(isCandidateRun(run(7, "in_progress", null), 7)).toBe(false);
    expect(isCandidateRun(run(8, "in_progress", null), 7)).toBe(true);
  });

  it("counts a run that is still going, whatever its conclusion reads", () => {
    expect(isCandidateRun(run(8, "queued", null), 7)).toBe(true);
    expect(isCandidateRun(run(8, "in_progress", null), 7)).toBe(true);
  });

  it("counts a completed run that succeeded - the previous fire did the work", () => {
    expect(isCandidateRun(run(8, "completed", "success"), 7)).toBe(true);
  });

  it("does not count a completed run that failed, so a fire after a broken one still runs", () => {
    expect(isCandidateRun(run(8, "completed", "failure"), 7)).toBe(false);
    expect(isCandidateRun(run(8, "completed", "cancelled"), 7)).toBe(false);
    expect(isCandidateRun(run(8, "completed", "timed_out"), 7)).toBe(false);
  });
});

describe("what counts as ingest work", () => {
  it("counts an Ingest Jobs job that is running or completed green", () => {
    expect(countsAsIngestWork(ingestRunning)).toBe(true);
    expect(countsAsIngestWork(ingestGreen)).toBe(true);
  });

  it("does not count an Ingest Jobs job that completed red", () => {
    expect(countsAsIngestWork(ingestRed)).toBe(false);
  });

  it("ignores every other job in the run - the guard job itself is green and did no work", () => {
    expect(countsAsIngestWork(job("Guard", "completed", "success"))).toBe(false);
    expect(countsAsIngestWork(job("Build", "in_progress", null))).toBe(false);
  });

  it("matches the name prefix the jq uses, not a substring", () => {
    expect(countsAsIngestWork(job("Ingest Jobs (Shard 12 of 12)", "in_progress", null))).toBe(true);
    expect(countsAsIngestWork(job("Pre-Ingest Jobs", "in_progress", null))).toBe(false);
  });
});

describe("the window", () => {
  it("formats SINCE the way the shell's date does: seconds, trailing Z, no milliseconds", () => {
    expect(recentRunSince(50, new Date("2026-12-13T09:00:30.123Z"))).toBe("2026-12-13T08:10:30Z");
    expect(recentRunSince(150, new Date("2026-12-13T09:00:00Z"))).toBe("2026-12-13T06:30:00Z");
  });

  it("keeps runs created at or after SINCE", () => {
    const since = "2026-12-13T08:10:30Z";
    const runs = [
      run(1, "completed", "success", "2026-12-13T08:10:30Z"),
      run(2, "completed", "success", "2026-12-13T08:11:00Z"),
      run(3, "completed", "success", "2026-12-13T08:10:29Z"),
    ];
    expect(runsWithinWindow(runs, since).map((r) => r.id)).toEqual([1, 2]);
  });

  /**
   * The defect, pinned so it cannot be fixed by accident and cannot be forgotten either: the window
   * compares CREATION time, so a run that has been going for hours is outside it and invisible.
   */
  it("KNOWN DEFECT: a long run created before the window is invisible even while it is still going", () => {
    const since = recentRunSince(50, new Date("2026-12-13T09:00:00Z"));
    const longRun = run(48523234284, "in_progress", null, "2026-12-13T06:00:00Z");
    const inWindow = runsWithinWindow([longRun], since);
    expect(inWindow).toEqual([]);
    const decision = decideRecentRunSkip(inWindow, 99, () => [ingestRunning]);
    expect(decision.skip).toBe(false);
    expect(decision.candidates).toEqual([]);
  });
});

describe("decideRecentRunSkip", () => {
  it("skips when a recent run has ingest work, and names the run and the count", () => {
    const runs = [run(8, "in_progress", null), run(9, "completed", "success")];
    const decision = decideRecentRunSkip(runs, 7, (id) => (id === 8 ? [ingestRunning, ingestGreen, ingestRed] : []));
    expect(decision).toMatchObject({ skip: true, runId: 8, jobCount: 2 });
    expect(decision.candidates).toEqual([8]);
  });

  it("does not skip when the recent run's guard skipped the ingest jobs, because it did no work", () => {
    const runs = [run(8, "completed", "success")];
    const decision = decideRecentRunSkip(runs, 7, () => [job("Guard", "completed", "success")]);
    expect(decision.skip).toBe(false);
    expect(decision.candidates).toEqual([8]);
  });

  it("keeps looking after a candidate that did no work, and stops at the first that did", () => {
    const runs = [run(8, "completed", "success"), run(9, "in_progress", null), run(10, "in_progress", null)];
    const asked: number[] = [];
    const decision = decideRecentRunSkip(runs, 7, (id) => {
      asked.push(id);
      return id === 9 ? [ingestRunning] : [job("Guard", "completed", "success")];
    });
    expect(decision).toMatchObject({ skip: true, runId: 9, jobCount: 1 });
    expect(asked).toEqual([8, 9]);
    expect(decision.candidates).toEqual([8, 9]);
  });

  it("does not skip on an empty run list, which is the first fire of the day", () => {
    expect(decideRecentRunSkip([], 7, () => [ingestRunning]).skip).toBe(false);
  });

  it("never consults the jobs of the run that is asking", () => {
    const asked: number[] = [];
    decideRecentRunSkip([run(7, "in_progress", null)], 7, (id) => {
      asked.push(id);
      return [ingestRunning];
    });
    expect(asked).toEqual([]);
  });
});
