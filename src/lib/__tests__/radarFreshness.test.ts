import { describe, expect, it } from "vitest";
import { evaluateRadarFreshness } from "../observability/radarFreshness";
import { decideSourceHealthGate } from "../observability/sourceHealthGate";

/**
 * The globe can be stale while every ingest run succeeds: dataAsOf only moves when a refresh picks up a finished
 * shard. On 12 Dec the payload served 11:43:37Z while a shard had completed at 14:37:37Z, and nothing in the repo
 * was watching it. The measurement reads the live payload rather than the refresh workflow's run history, because a
 * run that completes and writes nothing is invisible in the history and obvious in the payload.
 */

describe("radar payload against the newest completed ingest", () => {
  it("does NOT fire on today's state, because a late refresh is not a stopped one", () => {
    // 12 Dec, 17:29Z: payload 11:43:37Z while the newest shard finished 14:37:37Z. That is 2.9h behind the data, and
    // the refresh was merely late (due ~17:25Z, no run yet) - the age against the clock was 5.8h, but the age against
    // the newest ingest is what says whether the refresh is broken. It is not.
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T11:43:37Z", newestIngestFinishedAt: "2026-12-12T14:37:37Z", now: "2026-12-12T17:29:00Z", maxLagHours: 6 },
    );
    expect(r.lagHours).toBe(2.9);
    expect(r.status).toBe("ok");
  });

  it("fails at the threshold it is given, not at a fixed number", () => {
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T11:43:37Z", newestIngestFinishedAt: "2026-12-12T19:00:00Z", now: "2026-12-12T19:05:00Z", maxLagHours: 6 },
    );
    expect(r.lagHours).toBe(7.3);
    expect(r.status).toBe("behind");
    expect(r.reason).toContain("11:43:37Z");
    expect(r.reason).toContain("19:00:00Z");
  });

  it("is ok when the payload tracks the newest shard closely", () => {
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T14:37:37Z", newestIngestFinishedAt: "2026-12-12T14:37:37Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    expect(r.lagHours).toBe(0);
    expect(r.status).toBe("ok");
  });

  it("fails when the payload carries no dataAsOf while ingest is current", () => {
    // Ingest completed 3.4h ago, well inside the 6h threshold, so the data is being produced - and the payload
    // declines to say when its counts are from. That is not "nothing to judge": before this verdict existed the
    // check returned "insufficient" here and could not fire on the one state it was built to catch.
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: null, newestIngestFinishedAt: "2026-12-12T14:37:37Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    expect(r.status).toBe("missing");
    expect(r.lagHours).toBeNull();
    expect(r.reason).toContain("no dataAsOf");
    expect(r.reason).toContain("14:37:37Z");
  });

  it("says insufficient, not missing, when the payload has no dataAsOf and ingest has gone quiet too", () => {
    // Nothing completed inside the threshold, so a payload with no timestamp adds no evidence: the ingest gap check
    // owns that outage. Failing here would report the same cause twice.
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: null, newestIngestFinishedAt: "2026-12-11T06:00:00Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    expect(r.status).toBe("insufficient");
    expect(r.lagHours).toBeNull();
  });

  it("says insufficient when there is no completed ingest to compare against", () => {
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T11:43:37Z", newestIngestFinishedAt: null, now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    expect(r.status).toBe("insufficient");
  });

  it("does not call a payload unjudgeable over a sub-second ordering skew", () => {
    // The two timestamps come from different writers, so a few hundred milliseconds of ordering between them is not
    // evidence of anything. This is the shape that flapped in CI: fixtures derived from `now` landed a millisecond
    // apart, and the check read "ahead" on a cold runner and "ok" on a warm laptop.
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T14:37:37.500Z", newestIngestFinishedAt: "2026-12-12T14:37:37.000Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    expect(r.status).toBe("ok");
    expect(r.lagHours).toBe(0);
  });

  it("treats a payload ahead of the newest ingest as unjudgeable, not as fresh", () => {
    const r = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T20:00:00Z", newestIngestFinishedAt: "2026-12-12T14:37:37Z", now: "2026-12-12T20:05:00Z", maxLagHours: 6 },
    );
    expect(r.status).toBe("insufficient");
    expect(r.reason).toContain("ahead");
  });
});

describe("the gate fails on a stale radar", () => {
  const healthy = { status: "healthy" as const, reason: null } as any;
  const judged = { status: "healthy" as const, staleSources: [], neverSeenSources: [], insufficientEvidenceSources: [] } as any;

  it("exits 1 and raises an alert when the globe is behind", () => {
    const radarFreshness = evaluateRadarFreshness(
      { payloadDataAsOf: "2026-12-12T11:43:37Z", newestIngestFinishedAt: "2026-12-12T19:00:00Z", now: "2026-12-12T19:05:00Z", maxLagHours: 6 },
    );
    const d = decideSourceHealthGate({ health: healthy, freshness: judged, radarFreshness });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.error).toContain("radar payload is 7.3h behind");
  });

  it("exits 1 when the payload makes no freshness claim while ingest is current", () => {
    const radarFreshness = evaluateRadarFreshness(
      { payloadDataAsOf: null, newestIngestFinishedAt: "2026-12-12T14:37:37Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    const d = decideSourceHealthGate({ health: healthy, freshness: judged, radarFreshness });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.error).toContain("carries no dataAsOf");
  });

  it("does not exit 1 when the payload makes no claim and ingest is quiet too", () => {
    const radarFreshness = evaluateRadarFreshness(
      { payloadDataAsOf: null, newestIngestFinishedAt: "2026-12-11T06:00:00Z", now: "2026-12-12T18:00:00Z", maxLagHours: 6 },
    );
    const d = decideSourceHealthGate({ health: healthy, freshness: judged, radarFreshness });
    expect(d.exitCode).toBe(0);
  });

  it("leaves the previous behaviour untouched when no radar measurement is passed", () => {
    const d = decideSourceHealthGate({ health: healthy, freshness: judged });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
  });
});
