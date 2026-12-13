import { describe, expect, it } from "vitest";
import { evaluateSuccessGaps } from "../observability/sourceHealth";
import { decideSourceHealthGate } from "../observability/sourceHealthGate";

/**
 * The gate runs once a day and used to ask only "how old is the newest success right now". That is a sample, not a
 * measurement: a 23-hour outage that opens just after the check and closes just before the next one reads healthy,
 * because by then the newest success is recent again. Measured on the real history (4-12 Dec, 100 runs): median
 * success-to-success 1.33h, worst gap 22.9h on 6-7 Dec and 19.0h on 11-12 Dec, four of eight days over 11h.
 *
 * So the largest gap inside the window is reported, and the gate fails on it.
 */

const run = (finished_at: string, status = "success") => ({ finished_at, status, started_at: finished_at });

describe("largest success gap in the window", () => {
  it("sees a 23h gap that opened and closed between two daily checks", () => {
    // The case the old check missed: the newest success is one hour old, so "last success is older than 12h" is
    // false, while the worst gap in the window is 23h.
    const runs = [
      run("2026-12-07T22:00:00Z"), // closes the gap
      run("2026-12-06T23:00:00Z"), // opens it
      run("2026-12-06T21:30:00Z"),
      run("2026-12-06T20:00:00Z"),
    ];
    const gaps = evaluateSuccessGaps(runs, { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(gaps.maxGapHours).toBe(23);
    expect(gaps.status).toBe("exceeded");
    expect(gaps.from).toBe("2026-12-06T23:00:00.000Z");
    expect(gaps.to).toBe("2026-12-07T22:00:00.000Z");
  });

  it("passes a normal cadence", () => {
    const runs = ["2026-12-07T22:00:00Z", "2026-12-07T20:40:00Z", "2026-12-07T19:20:00Z"].map((t) => run(t));
    const gaps = evaluateSuccessGaps(runs, { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(gaps.maxGapHours).toBe(1.3);
    expect(gaps.status).toBe("ok");
  });

  it("reports a gap that has not closed yet, which is the dispatcher having stopped", () => {
    const runs = [run("2026-12-07T13:00:00Z"), run("2026-12-07T11:30:00Z")];
    const gaps = evaluateSuccessGaps(runs, { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(gaps.maxGapHours).toBe(10);
    expect(gaps.status).toBe("exceeded");
    expect(gaps.to).toBe("2026-12-07T23:00:00.000Z");
  });

  it("counts a warning run as a completed cycle, because the shard still ingested", () => {
    const runs = [run("2026-12-07T22:00:00Z", "warning"), run("2026-12-07T20:00:00Z")];
    const gaps = evaluateSuccessGaps(runs, { maxGapHours: 8 }, "2026-12-07T22:30:00Z");
    expect(gaps.maxGapHours).toBe(2);
    expect(gaps.status).toBe("ok");
  });

  it("ignores failed, cancelled and unparseable rows so a failed cycle is not mistaken for a completed one", () => {
    const runs = [
      run("2026-12-07T22:00:00Z"),
      run("2026-12-07T18:00:00Z", "failed"),
      run("2026-12-07T14:00:00Z", "cancelled"),
      { finished_at: "not-a-date", status: "success" },
      run("2026-12-07T20:00:00Z"),
    ];
    const gaps = evaluateSuccessGaps(runs, { maxGapHours: 8 }, "2026-12-07T22:30:00Z");
    expect(gaps.successes).toBe(2);
    expect(gaps.maxGapHours).toBe(2);
  });

  it("says insufficient rather than healthy when nothing in the window completed", () => {
    const gaps = evaluateSuccessGaps([run("2026-11-01T00:00:00Z")], { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(gaps.status).toBe("insufficient");
    expect(gaps.maxGapHours).toBeNull();
  });
});

describe("the gate fails on the gap", () => {
  const healthy = { status: "healthy" as const, reason: null } as any;
  const judged = { status: "healthy" as const, staleSources: [], neverSeenSources: [], insufficientEvidenceSources: [] } as any;

  it("a gap that opened and closed inside the window is a notice, not a failure", () => {
    // 23h between two completed cycles, both inside the window: an outage happened, and it is over. The gate used to
    // fail on this, and because the window is seven days one closed gap kept the cron red for a week.
    const successGaps = evaluateSuccessGaps([run("2026-12-06T23:00:00Z"), run("2026-12-07T22:00:00Z")], { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(successGaps.open).toBe(false);
    const d = decideSourceHealthGate({ health: healthy, freshness: judged, successGaps });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(String(d.notice)).toContain("23h");
    expect(String(d.notice)).toContain("has since closed");
  });

  it("exits 1 and raises an alert when the largest gap is still open", () => {
    // Nothing has completed since the gap started: that is a live failure, not history.
    const successGaps = evaluateSuccessGaps([run("2026-12-06T23:00:00Z")], { maxGapHours: 8 }, "2026-12-07T23:00:00Z");
    expect(successGaps.open).toBe(true);
    const d = decideSourceHealthGate({ health: healthy, freshness: judged, successGaps });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.error).toContain("24h");
  });

  it("leaves the previous behaviour untouched when no gap measurement is passed", () => {
    const d = decideSourceHealthGate({ health: healthy, freshness: judged });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
  });
});
