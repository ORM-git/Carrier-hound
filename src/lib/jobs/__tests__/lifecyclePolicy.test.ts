// Row 80 lifecycle policy, synthetic fixtures only. Decisions are NOT live lifecycle state.
// Policy values below are test-only, not proposed N or retention values.
import { describe, expect, it } from "vitest";
import {
  classifyArrival,
  evaluateLifecycleEvent,
  type ArrivalEvent,
  type LifecycleEvent,
  type LifecycleState,
} from "@/lib/jobs/lifecyclePolicy";

const DAY = 86_400_000;
const P = { version: "test-v1", expireAfterCompleteMisses: 3, archiveRetentionMs: 90 * DAY };
const AT = "2026-11-30T06:00:00Z";
const row = (o: Partial<LifecycleState> = {}): LifecycleState => ({
  jobId: "j1", source: "greenhouse", sourceJobId: "1", canonicalKey: "acme|engineer",
  isActive: true, status: "active", completeMisses: 0, lastSeenAt: "2026-11-29T06:00:00Z", ...o,
});
const ev = (kind: "present" | "update" | "missing", o: Record<string, unknown> = {}) =>
  ({ kind, source: "greenhouse", sourceJobId: "1", observedAt: AT, ...(kind === "missing" ? { runComplete: true } : {}), ...o }) as LifecycleEvent;
const arrival = (o: Partial<ArrivalEvent> = {}): ArrivalEvent =>
  ({ source: "greenhouse", sourceJobId: "2", canonicalKey: "acme|engineer", observedAt: AT, priors: [], ...o });
const archive = (s: LifecycleState, now = "2026-11-30T00:00:00Z") => evaluateLifecycleEvent(s, { kind: "archive_check", now }, P);

describe("row 80 lifecycle transitions", () => {
  it("1. a present observation resets the complete-miss count, with evidence and policy version", () => {
    const s = row({ completeMisses: 2 });
    const d = evaluateLifecycleEvent(s, ev("present"), P);
    expect(d).toMatchObject({ kind: "reset", nextCompleteMisses: 0, policyVersion: "test-v1" });
    expect(d.evidence).toEqual({ state: s, event: ev("present") });
    expect(s.completeMisses).toBe(2); // input not mutated
  });

  it("2. an update observation resets misses and is not a retained arrival", () => {
    const d = evaluateLifecycleEvent(row({ completeMisses: 1 }), ev("update"), P);
    expect(d).toMatchObject({ kind: "reset", nextCompleteMisses: 0 });
    // The same identity arriving again is an update, never an arrival.
    expect(classifyArrival(arrival({ sourceJobId: "1", priors: [row()] }), P).kind).toBe("unknown");
  });

  it("3. missing from an incomplete run: no increment, no expire candidate", () => {
    const d = evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing", { runComplete: false }), P);
    expect(d).toMatchObject({ kind: "miss_ignored_incomplete", nextCompleteMisses: null });
  });

  it("4. missing from a complete run increments only the complete-miss count", () => {
    const s = row({ completeMisses: 1 });
    const d = evaluateLifecycleEvent(s, ev("missing"), P);
    expect(d).toMatchObject({ kind: "complete_miss", nextCompleteMisses: 2 });
    expect(s).toEqual(row({ completeMisses: 1 }));
  });

  it("5. N complete misses makes an expire_candidate; N-1 does not; an already-inactive row is not re-expired", () => {
    expect(evaluateLifecycleEvent(row({ completeMisses: 1 }), ev("missing"), P)).toMatchObject({ kind: "complete_miss", nextCompleteMisses: 2 });
    expect(evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing"), P)).toMatchObject({ kind: "expire_candidate", nextCompleteMisses: 3 });
    expect(evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing"), { ...P, expireAfterCompleteMisses: 5 }).kind).toBe("complete_miss");
    expect(evaluateLifecycleEvent(row({ completeMisses: 2, isActive: false, status: "expired" }), ev("missing"), P).kind).toBe("complete_miss");
  });

  it("6. only an inactive expired row past retention is an archive_candidate", () => {
    const old = "2026-08-01T00:00:00Z"; // > 90 days before 30 Nov
    expect(archive(row({ isActive: false, status: "expired", lastSeenAt: old })).kind).toBe("archive_candidate");
    expect(archive(row({ isActive: true, status: "active", lastSeenAt: old })).kind).toBe("retain");
    expect(archive(row({ isActive: false, status: "inactive", lastSeenAt: old })).kind).toBe("retain");
    expect(archive(row({ isActive: true, status: "expired", lastSeenAt: old })).kind).toBe("retain");
    expect(archive(row({ isActive: false, status: "expired", lastSeenAt: "2026-11-01T00:00:00Z" })).kind).toBe("retain");
    // Strict boundary, as in archive_expired_jobs: exactly at the cutoff is retained.
    expect(archive(row({ isActive: false, status: "expired", lastSeenAt: "2026-09-01T00:00:00Z" })).kind).toBe("retain");
    expect(archive(row({ isActive: false, status: "expired", lastSeenAt: "2026-08-31T23:59:59.999Z" })).kind).toBe("archive_candidate");
  });

  it("7. a repost candidate stays apart from a retained arrival and keeps prior identity evidence", () => {
    const prior = row({ jobId: "old", sourceJobId: "1", isActive: false, status: "expired" });
    const d = classifyArrival(arrival({ priors: [prior] }), P);
    expect(d.kind).toBe("repost_candidate");
    expect(d.evidence.priors).toEqual([prior]);
    expect(classifyArrival(arrival({ priors: [row({ sourceJobId: "1" })] }), P).kind).toBe("repost_candidate"); // same board, new id
    expect(classifyArrival(arrival(), P).kind).toBe("retained_arrival");
  });

  it("8. a cross-board duplicate is not a repost", () => {
    const d = classifyArrival(arrival({ source: "lever", sourceJobId: "abc", priors: [row()] }), P);
    expect(d.kind).toBe("cross_board_duplicate");
  });

  it("9. missing completeness, timestamps or identity evidence is unknown, never a confident transition", () => {
    const unknowns = [
      evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing", { runComplete: undefined }), P),
      evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing", { runComplete: null }), P),
      evaluateLifecycleEvent(row(), ev("present", { observedAt: "" }), P),
      evaluateLifecycleEvent(row(), ev("missing", { observedAt: "not-a-date" }), P),
      evaluateLifecycleEvent(row({ sourceJobId: "" }), ev("present"), P),
      evaluateLifecycleEvent(row(), ev("present", { sourceJobId: "other" }), P),
      evaluateLifecycleEvent(row({ completeMisses: NaN }), ev("missing"), P),
      archive(row({ isActive: false, status: "expired", lastSeenAt: null })),
      evaluateLifecycleEvent(row({ isActive: false, status: "expired", lastSeenAt: "2026-01-01T00:00:00Z" }), { kind: "archive_check", now: "" }, P),
      classifyArrival(arrival({ canonicalKey: null, priors: [row({ isActive: false, status: "expired" })] }), P),
      classifyArrival(arrival({ observedAt: "" }), P),
      classifyArrival(arrival({ priors: undefined as unknown as LifecycleState[] }), P),
      classifyArrival(arrival({ priors: [row({ status: "" })] }), P),
    ];
    for (const d of unknowns) {
      expect(d.kind).toBe("unknown");
      expect(d.nextCompleteMisses).toBeNull();
      expect(d.policyVersion).toBe("test-v1");
    }
  });
});

describe("10. negative controls", () => {
  it("an incomplete run never expires, even at N-1 misses", () => {
    expect(evaluateLifecycleEvent(row({ completeMisses: 2 }), ev("missing", { runComplete: false }), P).kind).not.toBe("expire_candidate");
  });
  it("an active row is never archived", () => {
    expect(archive(row({ lastSeenAt: "2020-01-01T00:00:00Z" })).kind).not.toBe("archive_candidate");
  });
  it("no default N or retention: missing or invalid policy is invalid", () => {
    const bad = [undefined, null, {}, { ...P, version: "" }, { ...P, expireAfterCompleteMisses: undefined },
      { ...P, expireAfterCompleteMisses: 0 }, { ...P, expireAfterCompleteMisses: 2.5 }, { ...P, archiveRetentionMs: 0 },
      { ...P, archiveRetentionMs: Infinity }, { ...P, archiveRetentionMs: undefined }];
    for (const policy of bad) {
      expect(evaluateLifecycleEvent(row({ completeMisses: 99 }), ev("missing"), policy).kind).toBe("invalid");
      expect(classifyArrival(arrival(), policy).kind).toBe("invalid");
    }
  });
  it("a repost is never a first retained arrival", () => {
    const d = classifyArrival(arrival({ priors: [row({ sourceJobId: "1", isActive: false, status: "expired" })] }), P);
    expect(d.kind).not.toBe("retained_arrival");
  });
});
