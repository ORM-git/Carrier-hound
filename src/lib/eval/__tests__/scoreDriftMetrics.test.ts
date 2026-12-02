import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { evaluateScoreDrift } from "@/lib/eval/scoreDrift";
import { BUCKETS, driftReport, main, psi, recordSnapshots, type SnapshotSet } from "../../../../scripts/score-drift-metrics";

// Row 75 offline drift metrics over recorded fixture snapshots (docs/proposed/score_drift_metrics.md).
const DIR = "scripts/fixtures/score_drift";
const read = (f: string) => JSON.parse(readFileSync(`${DIR}/${f}`, "utf8"));
const baseline: SnapshotSet = read("baseline.json");
const current: SnapshotSet = read("current.json");

describe("recorded snapshots come from the real scorer, not hand-typed values", () => {
  it("re-recording inputs.json reproduces the committed baseline and current byte for byte", () => {
    const [b, c] = recordSnapshots(read("inputs.json"));
    expect(b).toEqual(baseline);
    expect(c).toEqual(current);
  });

  it("every record carries only fields the scorer produced: score, revision, instant and its own breakdown keys", () => {
    for (const r of [...baseline.records, ...current.records]) {
      expect(Object.keys(r).sort()).toEqual(["breakdown", "jobKey", "profileKey", "referenceInstant", "score", "scoreRevision", "tier"]);
      expect(Object.keys(r.breakdown).every((k) => /Score$/.test(k))).toBe(true);
    }
  });
});

describe("drift report over the fixture pair", () => {
  const report = driftReport(baseline, current, 0);

  it("version-mismatch counters: the salary-period and recency revisions are caught, the country-only update is a violation", () => {
    expect(report.versionCounters).toEqual({
      scorerVersionMismatch: false, revisionVersionNotSetVersion: 0, revisionTierNotRecordTier: 0,
      revisionSameScoreSame: 16, revisionSameScoreChanged: 2, revisionChangedScoreChanged: 4, revisionChangedScoreSame: 2,
      baselineOnly: 0, currentOnly: 0,
    });
    // The two violations are the country-only gap reported in scoreSameScoreInvariant.test.ts, Pro and Free.
    expect(report.invariantViolations.map((v) => [v.jobKey, v.tier])).toEqual([["backendRemoteCountryOnly", "p"], ["backendRemoteCountryOnly", "f"]]);
  });

  it("agrees with #923 evaluateScoreDrift: every violation is a changed record with no input_revision reason", () => {
    const toDrift = (s: SnapshotSet) => s.records.map((r) => ({
      snapshotId: s.snapshotSetId, capturedAt: s.capturedAt, jobKey: r.jobKey, profileKey: `${r.profileKey}/${r.tier}`,
      score: r.score, scorerVersion: String(s.scorerVersion), inputRevision: r.scoreRevision,
    }));
    const drift = evaluateScoreDrift(toDrift(baseline), toDrift(current), { policyVersion: "fixture", scoreDeltaTolerance: 0 });
    const silent = drift.records.filter((d) => d.status === "changed" && !d.reasons.some((x) => x.code === "input_revision"));
    expect(silent.map((d) => [d.jobKey, d.profileKey])).toEqual(report.invariantViolations.map((v) => [v.jobKey, `${v.profileKey}/${v.tier}`]));
    expect(drift.records.filter((d) => d.status === "changed").length).toBe(report.versionCounters.revisionSameScoreChanged + report.versionCounters.revisionChangedScoreChanged);
  });

  it("distribution shift: per-tier histograms sum to n, PSI is positive, mean pair delta matches the records", () => {
    for (const t of report.distribution) {
      expect(t.baseline.histogram.reduce((a, b) => a + b, 0)).toBe(t.baseline.n);
      expect(t.current.histogram.length).toBe(BUCKETS.length);
      expect(t.psi).toBeGreaterThan(0);
    }
    const p = report.distribution.find((t) => t.tier === "p")!;
    const deltas = baseline.records.filter((r) => r.tier === "p").map((r) => current.records.find((c) => c.jobKey === r.jobKey && c.profileKey === r.profileKey && c.tier === "p")!.score! - r.score!);
    expect(p.meanPairDelta).toBeCloseTo(deltas.reduce((a, b) => a + b, 0) / deltas.length, 4);
  });

  it("per-feature contribution shift names the components that moved (recency and location here)", () => {
    const moved = report.featureShift.filter((f) => f.pairsChanged > 0).map((f) => f.component);
    expect(moved).toEqual(expect.arrayContaining(["recencyScore", "locationScore"]));
    expect(report.featureShift.find((f) => f.component === "experienceScore")!.pairsChanged).toBe(0);
  });
});

describe("negative controls", () => {
  it("a set compared with itself shows no drift", () => {
    const r = driftReport(baseline, baseline, 0);
    expect(r.versionCounters.revisionSameScoreSame).toBe(baseline.records.length);
    expect(r.invariantViolations).toEqual([]);
    expect(r.distribution.every((t) => t.psi === 0 && t.meanPairDelta === 0)).toBe(true);
    expect(r.featureShift.every((f) => f.pairsChanged === 0)).toBe(true);
  });

  it("a changed scorer version, a mixed-version revision and a wrong tier prefix are each counted", () => {
    const bumped: SnapshotSet = { ...baseline, scorerVersion: 2, records: baseline.records.map((r, i) => (i === 0 ? { ...r, scoreRevision: r.scoreRevision.replace(".p.", ".f.") } : r)) };
    const c = driftReport(baseline, bumped, 0).versionCounters;
    expect(c.scorerVersionMismatch).toBe(true);
    expect(c.revisionVersionNotSetVersion).toBe(bumped.records.length);
    expect(c.revisionTierNotRecordTier).toBe(1);
  });

  it("a component present on one side only is counted, never read as 0", () => {
    const withExtra: SnapshotSet = { ...baseline, records: baseline.records.map((r) => ({ ...r, breakdown: { ...r.breakdown, resumeScore: 5 } })) };
    const f = driftReport(baseline, withExtra, 0).featureShift.find((x) => x.component === "resumeScore")!;
    expect(f).toMatchObject({ pairs: 0, presentOneSideOnly: baseline.records.length, meanShift: null });
  });

  it("tolerance absorbs small deltas; invalid tolerance and empty histograms are refused", () => {
    expect(driftReport(baseline, current, 100).versionCounters.revisionSameScoreChanged).toBe(0);
    expect(() => driftReport(baseline, current, -1)).toThrow();
    expect(() => driftReport(baseline, current, NaN)).toThrow();
    expect(psi([0, 0], [1, 1])).toBeNull();
  });

  it("CLI: report reads fixture files; unknown commands fail", () => {
    expect(JSON.parse(main(["report", "--baseline", `${DIR}/baseline.json`, "--current", `${DIR}/current.json`])).versionCounters.revisionSameScoreChanged).toBe(2);
    expect(() => main(["fetch"])).toThrow(/usage/);
  });

  it("offline only: the script imports no network, database or env client", () => {
    const src = readFileSync("scripts/score-drift-metrics.ts", "utf8");
    expect(src).not.toMatch(/supabase|fetch\(|https?:\/\/|dotenv|process\.env/);
  });
});
