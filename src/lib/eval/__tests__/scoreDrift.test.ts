// Row 75 contract, synthetic snapshots only. Results are NOT live production drift, and no judged set exists.
import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION, evaluateScoreDrift, type ScoreSnapshot } from "@/lib/eval/scoreDrift";

const POLICY = { policyVersion: "test-p1", scoreDeltaTolerance: 0 };
const snap = (o: Partial<ScoreSnapshot> = {}): ScoreSnapshot => ({
  snapshotId: "s-prev", capturedAt: "2026-11-29T00:00:00Z", jobKey: "job:1", profileKey: "profile:a",
  score: 72, scorerVersion: "v9", inputRevision: "v9.f.aaaa", provenance: { source: "fixture" }, ...o,
});
const next = (o: Partial<ScoreSnapshot> = {}) => snap({ snapshotId: "s-cur", capturedAt: "2026-11-30T00:00:00Z", ...o });
const one = (prev: ScoreSnapshot[], cur: ScoreSnapshot[], policy: unknown = POLICY) => {
  const r = evaluateScoreDrift(prev, cur, policy);
  expect(r).toMatchObject({ contractVersion: CONTRACT_VERSION, status: "ok" });
  expect(r.records).toHaveLength(1);
  return r.records[0];
};
const codes = (r: ReturnType<typeof one>) => r.reasons.map((x) => x.code);

describe("row 75 score drift contract", () => {
  it("1. same job/profile, fingerprint, scorer version and score is unchanged", () => {
    const r = one([snap()], [next()]);
    expect(r).toMatchObject({ status: "unchanged", delta: 0, reasons: [], scoreBefore: 72, scoreAfter: 72 });
    expect(r.before[0].provenance).toEqual({ source: "fixture" });
  });

  it("2. a score change with identical inputs is changed with reason unknown, not a guessed cause", () => {
    const r = one([snap()], [next({ score: 80 })]);
    expect(r).toMatchObject({ status: "changed", delta: 8, reasons: [{ code: "unknown" }] });
  });

  it("3. salary_period only when both snapshots supply salary-period evidence", () => {
    const supplied = one([snap({ salaryPeriod: "year" })], [next({ score: 60, inputRevision: "v9.f.bbbb", salaryPeriod: "month" })]);
    expect(supplied.reasons).toContainEqual({ code: "salary_period", field: "salaryPeriod", before: "year", after: "month" });
    const notSupplied = one([snap()], [next({ score: 60, inputRevision: "v9.f.bbbb", salaryPeriod: "month" })]);
    expect(codes(notSupplied)).toEqual(["input_revision"]);
  });

  it("4. recency_tier from tier or reference-instant evidence, only when supplied", () => {
    expect(codes(one([snap({ recencyTier: 5 })], [next({ score: 70, recencyTier: 3 })]))).toEqual(["recency_tier"]);
    const ref = one([snap({ referenceInstant: "2026-11-29T00:00:00Z" })], [next({ score: 70, referenceInstant: "2026-11-30T00:00:00Z" })]);
    expect(ref.reasons).toEqual([{ code: "recency_tier", field: "referenceInstant", before: "2026-11-29T00:00:00Z", after: "2026-11-30T00:00:00Z" }]);
    expect(codes(one([snap()], [next({ score: 70, recencyTier: 3 })]))).toEqual(["unknown"]);
  });

  it("5. coverage_change only when coverage is supplied on both; order does not matter", () => {
    expect(codes(one([snap({ coverage: ["skills", "salary"] })], [next({ score: 65, coverage: ["skills"] })]))).toEqual(["coverage_change"]);
    expect(codes(one([snap({ coverage: ["skills", "salary"] })], [next({ score: 65, coverage: ["salary", "skills"] })]))).toEqual(["unknown"]);
    expect(codes(one([snap()], [next({ score: 65, coverage: ["skills"] })]))).toEqual(["unknown"]);
  });

  it("6. scorer_version keeps both versions", () => {
    const r = one([snap()], [next({ score: 75, scorerVersion: "v10", inputRevision: "v10.f.aaaa" })]);
    expect(r.reasons).toEqual([
      { code: "scorer_version", field: "scorerVersion", before: "v9", after: "v10" },
      { code: "input_revision", field: "inputRevision", before: "v9.f.aaaa", after: "v10.f.aaaa" },
    ]);
  });

  it("7. missing previous snapshot or fingerprint is unknown with a reason", () => {
    expect(one([], [next()])).toMatchObject({ status: "unknown", detail: "no previous snapshot", reasons: [] });
    expect(one([snap()], [])).toMatchObject({ status: "unknown", detail: "no current snapshot" });
    expect(one([snap({ inputRevision: null })], [next({ score: 90 })])).toMatchObject({ status: "unknown", detail: "input fingerprint (inputRevision) is missing", delta: null });
    expect(one([snap()], [next({ scorerVersion: "" })])).toMatchObject({ status: "unknown", detail: "scorer version is missing" });
    expect(one([snap({ score: NaN })], [next()])).toMatchObject({ status: "unknown" });
  });

  it("8. conflicting snapshot identity is conflicting and keeps every record", () => {
    const a = next({ snapshotId: "s-cur-1", score: 70 });
    const b = next({ snapshotId: "s-cur-2", score: 90 });
    const r = one([snap()], [a, b]);
    expect(r).toMatchObject({ status: "conflicting", delta: null, reasons: [] });
    expect(r.after).toEqual([a, b]);
    expect(r.before).toEqual([snap()]);
    // An exact repeat of the same snapshot is not a conflict.
    expect(one([snap(), snap()], [next()]).status).toBe("unchanged");
    // Missing identity cannot be paired.
    expect(one([snap({ jobKey: "" })], [])).toMatchObject({ status: "unknown", detail: "snapshot identity (jobKey/profileKey) is missing" });
  });

  it("9. judged labels are reported as supplied evidence; absent judged data is not_supplied", () => {
    const r = one([snap({ judgedLabel: 2, judgedSetId: "set-1" })], [next({ score: 50, judgedLabel: 1, judgedSetId: "set-2" })]);
    expect(r.judged).toEqual({ status: "supplied", before: 2, after: 1, beforeSet: "set-1", afterSet: "set-2" });
    expect(codes(r)).toEqual(["judged_set_change", "judged_set_change"]);
    const none = one([snap()], [next({ score: 50 })]);
    expect(none.judged).toEqual({ status: "not_supplied" });
    expect(codes(none)).toEqual(["unknown"]);
  });

  it("10. the delta tolerance is caller-supplied; no hidden cutoff", () => {
    expect(one([snap()], [next({ score: 75 })], { policyVersion: "t", scoreDeltaTolerance: 5 }).status).toBe("unchanged");
    expect(one([snap()], [next({ score: 75 })], { policyVersion: "t", scoreDeltaTolerance: 2 }).status).toBe("changed");
    expect(one([snap()], [next({ score: 72.4 })]).status).toBe("changed"); // tolerance 0: any difference counts
    for (const policy of [undefined, null, {}, { policyVersion: "t" }, { policyVersion: "", scoreDeltaTolerance: 0 },
      { policyVersion: "t", scoreDeltaTolerance: -1 }, { policyVersion: "t", scoreDeltaTolerance: NaN }, { policyVersion: "t", scoreDeltaTolerance: "5" }]) {
      expect(evaluateScoreDrift([snap()], [next({ score: 99 })], policy)).toMatchObject({ status: "invalid", records: [] });
    }
  });
});

describe("11. negative controls", () => {
  it("score delta alone, cache age, page time or UI state never create a drift reason", () => {
    const noise = (o: object) => o as Partial<ScoreSnapshot>;
    const r = one(
      [snap(noise({ cacheAgeMs: 10, pageTime: "2026-11-29T10:00:00Z", uiState: { tab: "feed" } }))],
      [next({ score: 30, ...noise({ cacheAgeMs: 9_000_000, pageTime: "2026-11-30T23:00:00Z", uiState: { tab: "detail" } }) })]
    );
    expect(r).toMatchObject({ status: "changed", delta: -42 });
    expect(codes(r)).toEqual(["unknown"]);
  });
});
