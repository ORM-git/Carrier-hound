// Score/evaluation bundle, synthetic fixtures only. Nothing here measures real recommendation quality.
import { describe, expect, it } from "vitest";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import {
  CONTRACT_VERSION, coverageEvidence, cursorOrderEvidence, driftAlertInputs, qualityClaimEvidence, rankingQualityEvidence,
  runtimeBudgetEvidence, snapshotRevisionEvidence, type LabelSet, type ScoreSnapshotRecord,
} from "@/lib/eval/scoreEvaluationContracts";

const NOW = Date.parse("2026-11-25T00:00:00Z");
const job = { title: "Backend Engineer", location: "Remote", remote: true, posted_at: "2026-11-20T00:00:00Z", salary_min: 5000, salary_max: 7000, currency: "USD", salary_period: "monthly" };
const snap = (o: Partial<ScoreSnapshotRecord> = {}): ScoreSnapshotRecord => ({
  surface: "feed", snapshotId: "feed-1", jobKey: "job:1", profileKey: "p:a", score: 74, scorerVersion: "v9",
  inputRevision: scoreInputRevision(job, true, NOW), scoredAt: "2026-11-25T00:00:00Z", ...o,
});
const L = (mode: LabelSet["mode"], labels: LabelSet["labels"]): LabelSet => ({ mode, setId: `set-${mode}`, labels });
const lab = (jobId: string, relevance: 0 | 1 | 2 | 3, eligibility: "eligible" | "ineligible" = "eligible", judgeId = "j1") =>
  ({ jobId, profileKey: "p:a", relevance, eligibility, judgeId });
const ranking = { profileKey: "p:a", ranked: ["a", "b", "c", "d"], scores: [90, 80, 70, 60], pool: ["a", "b", "c", "d", "e"] };
const fixtureLabels = [lab("a", 3), lab("b", 0), lab("c", 2, "ineligible"), lab("d", 2), lab("e", 3)];

describe("score/evaluation evidence bundle", () => {
  it("1. fixed labels stay heuristic unless judged calibration evidence is supplied", () => {
    const r = qualityClaimEvidence({ displayScores: [82, 82, 82], displayLabel: "Strong match" });
    expect(r).toMatchObject({ contractVersion: CONTRACT_VERSION, row: "12", status: "blocked",
      value: { displayConsistency: "consistent", labelKind: "heuristic", qualityVerdict: "not_measured" } });
    expect(qualityClaimEvidence({ displayScores: [82, 82], displayLabel: "Strong match", labelSet: L("owner_judged", [lab("a", 3)]) }).value)
      .toMatchObject({ labelKind: "judged", qualityVerdict: "measured_on_judged_set" });
  });

  it("2. coverage/confidence stay separate and never raise a sparse-input score", () => {
    const r = coverageEvidence({ score: 41, coverageRatio: 0.2, inputConfidence: "low" });
    expect(r).toMatchObject({ row: "59", status: "present", value: { score: 41, coverageRatio: 0.2, inputConfidence: "low" } });
    expect(coverageEvidence({ score: 41, coverageRatio: 1.4, inputConfidence: "high" })).toMatchObject({ status: "unknown", value: { score: 41, coverageRatio: null } });
    expect(coverageEvidence({ score: 41 })).toMatchObject({ status: "unknown", value: { score: 41 } });
  });

  it("3. same score with different revision metadata is distinguished", () => {
    const detail = snap({ surface: "detail", snapshotId: "detail-1", inputRevision: "v9.p.other", scoredAt: "2026-11-25T01:00:00Z" });
    expect(snapshotRevisionEvidence(snap(), detail)).toMatchObject({ status: "present", value: { sameRevision: false, invalidated: "feed-1" } });
    expect(snapshotRevisionEvidence(snap(), snap({ surface: "detail" }))).toMatchObject({ status: "present", value: { sameRevision: true, invalidated: null } });
    expect(snapshotRevisionEvidence(snap(), snap({ surface: "detail", score: 80 })).status).toBe("conflicting");
    expect(snapshotRevisionEvidence(snap({ scoredAt: null }), snap()).status).toBe("unknown");
  });

  it("4. changed salary-period / recency revision invalidates the earlier snapshot", () => {
    const yearly = scoreInputRevision({ ...job, salary_period: "yearly" }, true, NOW);
    expect(snapshotRevisionEvidence(snap(), snap({ snapshotId: "feed-2", inputRevision: yearly, scoredAt: "2026-11-26T00:00:00Z" })).value)
      .toMatchObject({ sameRevision: false, invalidated: "feed-1" });
    const later = NOW + 60 * 86_400_000; // posted 2026-11-20, scored 60 days on: older recency tier
    const aged = scoreInputRevision(job, true, later);
    expect(aged).not.toBe(snap().inputRevision);
    expect(snapshotRevisionEvidence(snap(), snap({ snapshotId: "feed-3", inputRevision: aged, scoredAt: new Date(later).toISOString() })).value)
      .toMatchObject({ invalidated: "feed-1" });
  });

  it("5. NDCG@10, precision@10, eligible-recall and hard-filter errors are deterministic", () => {
    const r = rankingQualityEvidence({ ...ranking, labelSet: L("blind_rubric", fixtureLabels) });
    expect(r.status).toBe("present");
    const v = r.value as Record<string, unknown>;
    expect(v).toMatchObject({ labelMode: "blind_rubric", claim: "measured_on_judged_set", precisionAt10: 0.5, hardFilterViolations: ["c"] });
    expect(v.ndcgAt10).toBeCloseTo((7 + 3 / Math.log2(5)) / (7 + 7 / Math.log2(3) + 3 / 2), 9); // DCG a3,b0,c0(ineligible),d2 / IDCG a3,e3,d2
    expect(v.eligibleRecall).toBeCloseTo(2 / 3, 6); // a, d returned of eligible relevant a, d, e
    expect(rankingQualityEvidence({ ...ranking, labelSet: L("blind_rubric", fixtureLabels) }).value).toEqual(v);
  });

  it("6. missing judged labels are blocked with a reason", () => {
    expect(rankingQualityEvidence(ranking)).toMatchObject({ status: "blocked", reason: expect.stringContaining("no judged label set") });
    expect(rankingQualityEvidence({ ...ranking, labelSet: L("owner_judged", [{ ...lab("a", 3), profileKey: "p:other" }]) }).status).toBe("blocked");
  });

  it("7. synthetic labels are marked synthetic and never reported as real quality", () => {
    const r = rankingQualityEvidence({ ...ranking, labelSet: L("synthetic", fixtureLabels) });
    expect(r.value).toMatchObject({ labelMode: "synthetic", claim: "harness_only" });
    expect(qualityClaimEvidence({ displayScores: [90, 90], displayLabel: "Top match", labelSet: L("synthetic", fixtureLabels) }).value)
      .toMatchObject({ labelKind: "harness_only", qualityVerdict: "harness_only" });
  });

  it("8. mixed verified/unverified cursor fixture detects the leading-sort-key gap without skipping records", () => {
    const records = [{ id: "v1", verified: true }, { id: "v2", verified: true }, { id: "u1", verified: false }, { id: "u2", verified: null }];
    const bad = cursorOrderEvidence({ sortKeys: ["verified", "score", "id"], cursorKeys: ["score", "id"], records, pages: [["v1", "v2"], ["v2", "u2"]] });
    expect(bad).toMatchObject({ status: "conflicting", value: { leadingKeyInCursor: false, missingIds: ["u1"], duplicateIds: ["v2"], unverifiedIds: ["u1", "u2"] } });
    // Complete pages do not excuse a cursor that omits the leading sort key.
    expect(cursorOrderEvidence({ sortKeys: ["verified", "score", "id"], cursorKeys: ["score", "id"], records, pages: [["v1", "v2"], ["u1", "u2"]] }))
      .toMatchObject({ status: "conflicting", reason: 'leading sort key "verified" is not in cursor identity' });
    const ok = cursorOrderEvidence({ sortKeys: ["verified", "score", "id"], cursorKeys: ["verified", "score", "id"], records, pages: [["v1", "v2"], ["u1", "u2"]] });
    expect(ok).toMatchObject({ status: "present", value: { leadingKeyInCursor: true, missingIds: [], duplicateIds: [] } });
  });

  it("9. runtime timing fixtures validate p50/p95/budget without instrumentation", () => {
    const trace = { traceSource: "fixture:row45", route: "/api/jobs", samplesMs: [100, 120, 140, 160, 900] };
    expect(runtimeBudgetEvidence(trace, { budgetVersion: "b1", p50Ms: 150, p95Ms: 1000 }).value).toMatchObject({ n: 5, p50Ms: 140, p95Ms: 900, status: "within_budget" });
    expect(runtimeBudgetEvidence(trace, { budgetVersion: "b1", p50Ms: 150, p95Ms: 500 }).value).toMatchObject({ status: "over_budget" });
    expect(runtimeBudgetEvidence(trace, null).status).toBe("blocked");
    expect(runtimeBudgetEvidence({ ...trace, samplesMs: [1, -2] }, { budgetVersion: "b1", p50Ms: 1, p95Ms: 1 }).status).toBe("unknown");
  });

  it("10. score-version mismatch, drift window and judged evidence are separate alert inputs", () => {
    const rec = (jobKey: string, at: string, codes: string[], judged = "not_supplied", status = "changed") =>
      ({ status, jobKey, profileKey: "p:a", reasons: codes.map((code) => ({ code })), after: [{ capturedAt: at }], judged: { status: judged } });
    const r = driftAlertInputs([
      rec("j1", "2026-11-29T12:00:00Z", ["scorer_version", "input_revision"]),
      rec("j2", "2026-11-29T13:00:00Z", ["unknown"], "supplied"),
      rec("j3", "2026-11-20T00:00:00Z", ["scorer_version"]),
    ], { from: "2026-11-29T00:00:00Z", to: "2026-11-30T00:00:00Z" });
    expect(r.value).toEqual({
      window: { from: "2026-11-29T00:00:00Z", to: "2026-11-30T00:00:00Z", records: 2 },
      scorerVersionMismatch: [{ jobKey: "j1", profileKey: "p:a" }], changedInWindow: 2, conflicting: 0, judgedEvidence: { status: "present", records: 1 },
    });
    expect(driftAlertInputs(undefined, undefined)).toMatchObject({ status: "blocked", reason: expect.stringContaining("#923") });
  });

  it("11. conflicting judged labels keep all evidence and return conflicting", () => {
    const labels = [lab("a", 3, "eligible", "owner"), lab("a", 1, "eligible", "rubric-2"), lab("b", 0)];
    const r = rankingQualityEvidence({ ...ranking, labelSet: L("owner_judged", labels) });
    expect(r.status).toBe("conflicting");
    expect(r.value).toBeUndefined();
    expect(r.provenance.slice(1)).toEqual([labels[0], labels[1]]);
  });
});

describe("12. negative controls", () => {
  it("display equality, cached equality, marketing wording or a high deterministic score never prove quality", () => {
    for (const input of [
      { displayScores: [99, 99, 99], displayLabel: "Perfect match - guaranteed hire" },
      { displayScores: [97, 97], displayLabel: "Top 1% fit" },
    ]) expect(qualityClaimEvidence(input)).toMatchObject({ status: "blocked", value: { qualityVerdict: "not_measured" } });
    expect(snapshotRevisionEvidence(snap({ score: 99 }), snap({ surface: "detail", score: 99 })).value).not.toHaveProperty("qualityVerdict");
  });
});
