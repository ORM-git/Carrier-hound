/**
 * Row 75 offline score drift metrics. Offline only: reads fixture JSON, never the network or a database, and is
 * imported by nothing in src/. See docs/proposed/score_drift_metrics.md.
 *
 *   tsx scripts/score-drift-metrics.ts record --inputs scripts/fixtures/score_drift/inputs.json --out-dir scripts/fixtures/score_drift
 *   tsx scripts/score-drift-metrics.ts report --baseline <snap.json> --current <snap.json> [--tolerance 0]
 *
 * `record` runs the real scorer (sharedDisplayScore / scoreJobRecommendation / scoreInputRevision, unchanged) over
 * fixture jobs and profiles, so every snapshot value is produced by production code, never typed in by hand.
 * `report` compares two snapshot sets. Pairing per (jobKey, profileKey, tier) and per-record drift reasons are
 * #923's evaluateScoreDrift; this script adds the set-level metrics #923 does not compute.
 */
import fs from "node:fs";
import path from "node:path";
import { MATCH_SCORE_VERSION, scoreInputRevision } from "../src/lib/matcher/scoring";
import { scoreJobRecommendation, type OnboardingAnswers } from "../src/lib/jobs/recommendations";
import { sharedDisplayScore } from "../src/lib/jobs/displayScore";

export const METRICS_VERSION = "row75-score-drift-metrics-v1";

export interface SnapshotRecord {
  jobKey: string;
  profileKey: string;
  tier: "p" | "f";
  score: number | null;
  scoreRevision: string;
  referenceInstant: string;
  /** scoreJobRecommendation breakdown exactly as returned (absent components stay absent). */
  breakdown: Record<string, number>;
}
export interface SnapshotSet { snapshotSetId: string; capturedAt: string; scorerVersion: number; records: SnapshotRecord[] }

export interface RecordInputs {
  profiles: Record<string, OnboardingAnswers>;
  jobs: Record<string, Record<string, unknown>>;
  sets: Array<{ snapshotSetId: string; referenceInstant: string; jobOverrides?: Record<string, Record<string, unknown>> }>;
}

const PAID_STRIP = { description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };

/** One snapshot set per inputs.sets entry, each scored at its own single reference instant (#759). */
export function recordSnapshots(inputs: RecordInputs): SnapshotSet[] {
  return inputs.sets.map((set) => {
    const now = Date.parse(set.referenceInstant);
    if (!Number.isFinite(now)) throw new Error(`invalid referenceInstant for ${set.snapshotSetId}`);
    const records: SnapshotRecord[] = [];
    for (const [jobKey, base] of Object.entries(inputs.jobs)) {
      const job = { ...base, ...(set.jobOverrides?.[jobKey] ?? {}) };
      for (const [profileKey, answers] of Object.entries(inputs.profiles)) {
        for (const tier of ["p", "f"] as const) {
          const isPro = tier === "p";
          const { breakdown } = scoreJobRecommendation((isPro ? job : { ...job, ...PAID_STRIP }) as any, answers, now);
          records.push({
            jobKey, profileKey, tier,
            score: sharedDisplayScore(job, answers, isPro, now),
            scoreRevision: scoreInputRevision(job, isPro, now),
            referenceInstant: set.referenceInstant,
            breakdown: { ...breakdown } as Record<string, number>,
          });
        }
      }
    }
    return { snapshotSetId: set.snapshotSetId, capturedAt: set.referenceInstant, scorerVersion: MATCH_SCORE_VERSION, records };
  });
}

// Display scores are clamped to 10..99, so ten fixed buckets cover the whole range.
export const BUCKETS = [10, 20, 30, 40, 50, 60, 70, 80, 90] as const;
const bucketOf = (s: number) => Math.max(0, BUCKETS.findIndex((b, i) => s >= b && (i === BUCKETS.length - 1 || s < BUCKETS[i + 1])));
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1)))];
};
const mean = (xs: number[]) => (xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(4) : null);

function distribution(records: SnapshotRecord[]) {
  const scores = records.map((r) => r.score).filter((s): s is number => typeof s === "number" && Number.isFinite(s));
  const histogram = BUCKETS.map(() => 0);
  scores.forEach((s) => histogram[bucketOf(s)]++);
  return { n: scores.length, nullScores: records.length - scores.length, mean: mean(scores), p10: quantile(scores, 0.1), p50: quantile(scores, 0.5), p90: quantile(scores, 0.9), histogram };
}

/** Population stability index over the fixed buckets. Report only: no alert threshold (owner policy, not set here). */
export function psi(before: number[], after: number[]): number | null {
  const nb = before.reduce((a, b) => a + b, 0), na = after.reduce((a, b) => a + b, 0);
  if (!nb || !na) return null;
  const eps = 1e-4; // empty-bucket floor so ln() stays finite
  let total = 0;
  before.forEach((b, i) => {
    const pb = Math.max(b / nb, eps), pa = Math.max(after[i] / na, eps);
    total += (pa - pb) * Math.log(pa / pb);
  });
  return +total.toFixed(6);
}

const key = (r: SnapshotRecord) => JSON.stringify([r.jobKey, r.profileKey, r.tier]);
const revVersion = (rev: string) => rev.split(".")[0];
const revTier = (rev: string) => rev.split(".")[1];

export function driftReport(baseline: SnapshotSet, current: SnapshotSet, tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error("tolerance must be a finite number >= 0");
  const b = new Map(baseline.records.map((r) => [key(r), r]));
  const c = new Map(current.records.map((r) => [key(r), r]));
  const pairs = Array.from(b.keys()).filter((k) => c.has(k)).map((k) => [b.get(k)!, c.get(k)!] as const);
  const scoreChanged = (x: SnapshotRecord, y: SnapshotRecord) =>
    x.score === null || y.score === null ? x.score !== y.score : Math.abs(y.score - x.score) > tolerance;

  const counters = {
    scorerVersionMismatch: baseline.scorerVersion !== current.scorerVersion,
    // A record whose revision carries another scoring version than its own set: mixed-version snapshot.
    revisionVersionNotSetVersion: [...baseline.records.filter((r) => revVersion(r.scoreRevision) !== String(baseline.scorerVersion)), ...current.records.filter((r) => revVersion(r.scoreRevision) !== String(current.scorerVersion))].length,
    revisionTierNotRecordTier: [...baseline.records, ...current.records].filter((r) => revTier(r.scoreRevision) !== r.tier).length,
    revisionSameScoreSame: pairs.filter(([x, y]) => x.scoreRevision === y.scoreRevision && !scoreChanged(x, y)).length,
    // Row 43 invariant violation: the client would reuse the old score for a changed one.
    revisionSameScoreChanged: pairs.filter(([x, y]) => x.scoreRevision === y.scoreRevision && scoreChanged(x, y)).length,
    revisionChangedScoreChanged: pairs.filter(([x, y]) => x.scoreRevision !== y.scoreRevision && scoreChanged(x, y)).length,
    // Over-invalidation: harmless for correctness, costs a cache miss.
    revisionChangedScoreSame: pairs.filter(([x, y]) => x.scoreRevision !== y.scoreRevision && !scoreChanged(x, y)).length,
    baselineOnly: Array.from(b.keys()).filter((k) => !c.has(k)).length,
    currentOnly: Array.from(c.keys()).filter((k) => !b.has(k)).length,
  };
  const violations = pairs.filter(([x, y]) => x.scoreRevision === y.scoreRevision && scoreChanged(x, y))
    .map(([x, y]) => ({ jobKey: x.jobKey, profileKey: x.profileKey, tier: x.tier, scoreRevision: x.scoreRevision, scoreBefore: x.score, scoreAfter: y.score }));

  const tiers = (["p", "f"] as const).map((tier) => {
    const db = distribution(baseline.records.filter((r) => r.tier === tier));
    const dc = distribution(current.records.filter((r) => r.tier === tier));
    const deltas = pairs.filter(([x, y]) => x.tier === tier && typeof x.score === "number" && typeof y.score === "number").map(([x, y]) => (y.score as number) - (x.score as number));
    return { tier, baseline: db, current: dc, psi: psi(db.histogram, dc.histogram), meanPairDelta: mean(deltas), changedBeyondTolerance: deltas.filter((d) => Math.abs(d) > tolerance).length };
  });

  const components = Array.from(new Set(pairs.flatMap(([x, y]) => [...Object.keys(x.breakdown), ...Object.keys(y.breakdown)]))).sort();
  const featureShift = components.map((name) => {
    const both = pairs.filter(([x, y]) => typeof x.breakdown[name] === "number" && typeof y.breakdown[name] === "number");
    const before = both.map(([x]) => x.breakdown[name]), after = both.map(([, y]) => y.breakdown[name]);
    return {
      component: name, pairs: both.length,
      // Present on one side only: counted, never treated as 0.
      presentOneSideOnly: pairs.filter(([x, y]) => (typeof x.breakdown[name] === "number") !== (typeof y.breakdown[name] === "number")).length,
      meanBefore: mean(before), meanAfter: mean(after),
      meanShift: before.length ? +(mean(after)! - mean(before)!).toFixed(4) : null,
      pairsChanged: both.filter(([x, y]) => x.breakdown[name] !== y.breakdown[name]).length,
    };
  });

  return {
    metricsVersion: METRICS_VERSION, baseline: baseline.snapshotSetId, current: current.snapshotSetId, tolerance,
    boundary: "offline fixture snapshots only: not production behaviour, not relevance or calibration evidence",
    distribution: tiers, versionCounters: counters, invariantViolations: violations, featureShift,
  };
}

function arg(argv: string[], name: string) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));

export function main(argv: string[]): string {
  const [cmd] = argv;
  if (cmd === "record") {
    const inputs = arg(argv, "--inputs"), outDir = arg(argv, "--out-dir");
    if (!inputs || !outDir) throw new Error("record needs --inputs and --out-dir");
    const sets = recordSnapshots(readJson(inputs));
    for (const s of sets) fs.writeFileSync(path.join(outDir, `${s.snapshotSetId}.json`), JSON.stringify(s, null, 2) + "\n");
    return sets.map((s) => `${s.snapshotSetId}: ${s.records.length} records`).join("\n");
  }
  if (cmd === "report") {
    const bl = arg(argv, "--baseline"), cur = arg(argv, "--current");
    if (!bl || !cur) throw new Error("report needs --baseline and --current");
    return JSON.stringify(driftReport(readJson(bl), readJson(cur), Number(arg(argv, "--tolerance") ?? 0)), null, 2);
  }
  throw new Error("usage: score-drift-metrics.ts record|report (see file header)");
}

if (process.argv[1] && /score-drift-metrics\.ts$/.test(process.argv[1])) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
