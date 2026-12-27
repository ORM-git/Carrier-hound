import { describe, expect, it } from "vitest";
import { buildLifecycleEvent, LIFECYCLE_EVENTS_VERSION } from "../lifecycleEvents";

const base = { jobId: "j1", at: "2026-11-30T10:00:00.000Z" };

describe("row 35 lifecycle events (offline contract, unwired)", () => {
  it("is versioned", () => {
    expect(LIFECYCLE_EVENTS_VERSION).toBe("lifecycle-events-v1");
    expect(buildLifecycleEvent({ ...base, kind: "seen" }).version).toBe(LIFECYCLE_EVENTS_VERSION);
  });

  it("an expiry must name its complete-fetch evidence", () => {
    expect(() => buildLifecycleEvent({ ...base, kind: "expired" })).toThrow(/evidence fetch ids/);
    const e = buildLifecycleEvent({ ...base, kind: "expired", evidenceFetchIds: ["f1", "f2", "f3"] });
    expect(e.evidenceFetchIds).toEqual(["f1", "f2", "f3"]);
    expect(e.actor).toBeNull();
  });

  it("a deletion must name its actor; other kinds must not carry one", () => {
    expect(() => buildLifecycleEvent({ ...base, kind: "deleted" })).toThrow(/actor/);
    expect(buildLifecycleEvent({ ...base, kind: "deleted", actor: "owner-sql-20261201" }).actor).toBe("owner-sql-20261201");
    expect(() => buildLifecycleEvent({ ...base, kind: "seen", actor: "x" })).toThrow(/only set for deleted/);
  });

  it("repost and reactivation are distinct events", () => {
    expect(buildLifecycleEvent({ ...base, kind: "reposted" }).kind).toBe("reposted");
    expect(buildLifecycleEvent({ ...base, kind: "reactivated" }).kind).toBe("reactivated");
  });

  it("rejects missing job id and bad timestamps", () => {
    expect(() => buildLifecycleEvent({ jobId: " ", kind: "seen", at: base.at })).toThrow(/jobId/);
    expect(() => buildLifecycleEvent({ ...base, kind: "seen", at: "junk" })).toThrow(/ISO/);
  });
});
