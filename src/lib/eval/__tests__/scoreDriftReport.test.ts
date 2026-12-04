import { describe, expect, it } from "vitest";
import { evaluateScoreDrift } from "../scoreDrift";
import { snapshotsFromRecommended, summarize } from "../../../../scripts/score-drift-report";

const opts = (at: string) => ({ profileKey: "u1", scorerVersion: "v9", capturedAt: at, snapshotId: `u1@${at}` });

describe("score-drift-report (row 75 CLI helpers)", () => {
  it("captures id, score and scoreRevision, and keeps missing values as null (never invents them)", () => {
    const s = snapshotsFromRecommended({ jobs: [{ id: "a", matchScore: 80, scoreRevision: "r1" }, { id: "b" }, { matchScore: 5 }] }, opts("t0"));
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ jobKey: "a", score: 80, inputRevision: "r1", scorerVersion: "v9", profileKey: "u1" });
    expect(s[1]).toMatchObject({ jobKey: "b", score: null, inputRevision: null });
  });
  it("names input_revision as a cause only when the recorded revision differs, else reason unknown", () => {
    const before = snapshotsFromRecommended({ jobs: [{ id: "a", matchScore: 70, scoreRevision: "r" }, { id: "b", matchScore: 60, scoreRevision: "r" }, { id: "c", matchScore: 50, scoreRevision: "r" }] }, opts("t0"));
    const after = snapshotsFromRecommended({ jobs: [{ id: "a", matchScore: 75, scoreRevision: "r2" }, { id: "b", matchScore: 66, scoreRevision: "r" }, { id: "c", matchScore: 50, scoreRevision: "r" }] }, opts("t1"));
    const sum = summarize(evaluateScoreDrift(before, after, { policyVersion: "p", scoreDeltaTolerance: 1 }));
    expect(sum).toMatchObject({ pairs: 3, unchanged: 1, changed: 2, unknown: 0, changedByReason: { input_revision: 1, unknown: 1 } });
  });
  it("a missing snapshot on one side is unknown, not drift", () => {
    const before = snapshotsFromRecommended({ jobs: [{ id: "a", matchScore: 70, scoreRevision: "r" }] }, opts("t0"));
    const sum = summarize(evaluateScoreDrift(before, [], { policyVersion: "p", scoreDeltaTolerance: 0 }));
    expect(sum).toMatchObject({ unknown: 1, changed: 0 });
  });
  it("rejects a policy with no tolerance (no default)", () => {
    expect(evaluateScoreDrift([], [], { policyVersion: "p" }).status).toBe("invalid");
  });
});
