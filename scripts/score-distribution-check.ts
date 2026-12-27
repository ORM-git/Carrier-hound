/**
 * Row 75: score distribution vs a committed baseline. Offline; no network, no DB (the owner runs the SELECT-only SQL in
 * docs/proposed/row75_score_distribution.READONLY.sql and saves its JSON cell).
 *   npx tsx scripts/score-distribution-check.ts --sample s.json --save-baseline docs/baselines/score-drift-live.json
 *   npx tsx scripts/score-distribution-check.ts --sample s.json            (compares with the committed live baseline)
 *   npx tsx scripts/score-distribution-check.ts --check-baseline           (exit 1 with a clear message while missing)
 *   npx tsx scripts/score-distribution-check.ts --write-golden-baseline    (regenerates docs/baselines/score-drift-golden.json)
 * Scores every sampled job for each golden profile with the real scorer at the sample's captured_at.
 * PASS rule (per profile): |mean delta| <= 3 AND |p50 delta| <= 5 AND every label share within 5 percentage points
 * (DRIFT_TOLERANCES, final: owner decision for #1151, 4 Dec). Exit 0 PASS, 1 FAIL or baseline missing, 2 bad input.
 * Note: a FAIL can be inventory change OR scorer change; the golden corpus test isolates the scorer.
 */
import * as fs from "node:fs";
import corpus from "../src/lib/eval/__fixtures__/golden-score-corpus.json";
import { scoreJobRecommendation } from "../src/lib/jobs/recommendations";
import { goldenAnswers } from "../src/lib/eval/goldenScoreCorpus";
import { gradeForScore, MATCH_SCORE_VERSION } from "../src/lib/matcher/scoring";

/** Final (owner, 4 Dec): mean +-3, median (p50) +-5, each label share +-5 percentage points, sample 2000. */
export const DRIFT_TOLERANCES = Object.freeze({ mean: 3, p50: 5, share: 5 });
export const DRIFT_SAMPLE_SIZE = 2000;
/** Committed baselines: distributions only (counts and percentiles per golden profile), no job or personal data. */
export const LIVE_BASELINE_PATH = "docs/baselines/score-drift-live.json";
export const GOLDEN_BASELINE_PATH = "docs/baselines/score-drift-golden.json";

/** The live baseline, or a message saying exactly how the owner creates it. */
export function readLiveBaseline(path: string = LIVE_BASELINE_PATH): { ok: true; base: { scoreVersion: number; captured_at: string; dists: Record<string, Dist> } } | { ok: false; message: string } {
  const how = `run docs/proposed/row75_score_distribution.READONLY.sql, save its JSON cell as sample.json, then: npx tsx scripts/score-distribution-check.ts --sample sample.json --save-baseline ${LIVE_BASELINE_PATH}`;
  if (!fs.existsSync(path)) return { ok: false, message: `FAIL: live score baseline is missing at ${path}. Owner: ${how}` };
  try {
    const base = JSON.parse(fs.readFileSync(path, "utf8"));
    if (!base || typeof base.dists !== "object" || !Object.keys(base.dists).length) return { ok: false, message: `FAIL: live score baseline at ${path} has no distributions. Owner: ${how}` };
    return { ok: true, base };
  } catch {
    return { ok: false, message: `FAIL: live score baseline at ${path} is not valid JSON. Owner: ${how}` };
  }
}

export type Dist = { n: number; mean: number; p10: number; p50: number; p90: number; labels: Record<string, number> };
const LABELS = ["high", "good", "moderate", "low"];

export function distribution(scores: number[]): Dist {
  const s = [...scores].sort((a, b) => a - b);
  const q = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN);
  const labels: Record<string, number> = Object.fromEntries(LABELS.map((l) => [l, 0]));
  for (const x of s) labels[gradeForScore(Math.max(0, Math.min(100, Math.round(x))))]++;
  return { n: s.length, mean: s.length ? Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 100) / 100 : NaN, p10: q(0.1), p50: q(0.5), p90: q(0.9), labels };
}

export function compare(base: Dist, cur: Dist, tol: { mean: number; share: number; p50: number }): string[] {
  const fails: string[] = [];
  if (!(cur.n > 0)) return ["empty sample"];
  if (Math.abs(cur.mean - base.mean) > tol.mean) fails.push(`mean ${base.mean} -> ${cur.mean}`);
  if (Math.abs(cur.p50 - base.p50) > tol.p50) fails.push(`p50 ${base.p50} -> ${cur.p50}`);
  for (const l of LABELS) {
    const b = (100 * base.labels[l]) / base.n, c = (100 * cur.labels[l]) / cur.n;
    if (Math.abs(c - b) > tol.share) fails.push(`${l} share ${b.toFixed(1)}% -> ${c.toFixed(1)}%`);
  }
  return fails;
}

/**
 * The distributions for a sample, one per golden profile.
 *
 * The answers go through goldenAnswers(), not p.answers (21 Dec 2026). A corpus profile carries its resume as a
 * CandidateProfile, and the scorer reads a resumeProfile; scoring the raw answers therefore scored every pair 0 and
 * this function reported four all-zero distributions. The committed golden baseline was written from that output, so
 * the drift gate compared zeros with zeros and could not move: a change to what the scorer reads left it green. The
 * corpus's own computeGolden() already maps through this door, and its comment says why - "without it every pair
 * scored 0 and the whole golden read low, which would have made the gate pass on nothing." This function was the one
 * place that had not.
 *
 * What the gate now pins, and what it does not: with RECOMMENDED_LEAN_SCORING_INPUTS off, a wiring change to the
 * lean scoring inputs moves nothing here, because no row reaching the scorer carries the field unless the lean block
 * runs. If that flag is ever turned on, the numbers move and the flag's PR must either bump MATCH_SCORE_VERSION or
 * regenerate docs/baselines/score-drift-golden.json with `npx tsx scripts/score-distribution-check.ts
 * --write-golden-baseline` - that regeneration is the gate working, not the gate being silenced.
 */
export function profileDistributions(sample: { captured_at: string; jobs: any[] }): Record<string, Dist> {
  const now = Date.parse(sample.captured_at);
  return Object.fromEntries(
    corpus.profiles.map((p) => [p.key, distribution(sample.jobs.map((j) => scoreJobRecommendation(j, goldenAnswers(p, now) as any, now).score))]),
  );
}

function main(argv: string[]) {
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const bad = (m: string): never => { console.error(m); process.exit(2); };
  if (argv.includes("--check-baseline")) {
    const r = readLiveBaseline(arg("--baseline"));
    console.log(r.ok ? `live baseline present (${Object.keys(r.base.dists).length} profiles, captured ${r.base.captured_at})` : r.message);
    process.exit(r.ok ? 0 : 1);
  }
  if (argv.includes("--write-golden-baseline")) {
    fs.writeFileSync(GOLDEN_BASELINE_PATH, JSON.stringify(goldenBaseline(), null, 2) + "\n");
    console.log(`golden baseline written -> ${GOLDEN_BASELINE_PATH}`);
    return;
  }
  const samplePath = arg("--sample") ?? bad("--sample required");
  const raw = JSON.parse(fs.readFileSync(samplePath, "utf8"));
  const sample = raw.sample ?? raw;
  if (!sample?.captured_at || !Array.isArray(sample.jobs) || !sample.jobs.length) bad("sample needs captured_at and a non-empty jobs array");
  if (sample.jobs.length > DRIFT_SAMPLE_SIZE) bad(`sample has ${sample.jobs.length} jobs; the owner SQL caps it at ${DRIFT_SAMPLE_SIZE}`);
  if (sample.jobs.length < DRIFT_SAMPLE_SIZE) console.log(`note: sample has ${sample.jobs.length} jobs (< ${DRIFT_SAMPLE_SIZE}: fewer active jobs than the cap)`);
  const dists = profileDistributions(sample);
  const save = arg("--save-baseline");
  if (save) {
    fs.writeFileSync(save, JSON.stringify({ scoreVersion: MATCH_SCORE_VERSION, captured_at: sample.captured_at, dists }, null, 2) + "\n");
    console.log(`baseline saved (${sample.jobs.length} jobs, MATCH_SCORE_VERSION ${MATCH_SCORE_VERSION}) -> ${save}`);
    return;
  }
  const live = readLiveBaseline(arg("--baseline"));
  if (!live.ok) { console.error(live.message); process.exit(1); }
  const base = live.base;
  const t = DRIFT_TOLERANCES;
  if (base.scoreVersion !== MATCH_SCORE_VERSION) console.log(`note: baseline is MATCH_SCORE_VERSION ${base.scoreVersion}, code is ${MATCH_SCORE_VERSION}: expect drift, save a new baseline`);
  let failed = 0;
  console.log("profile | n | mean | p10/p50/p90 | high/good/moderate/low | result");
  for (const [k, cur] of Object.entries(dists)) {
    const f = base.dists[k] ? compare(base.dists[k], cur, t) : ["profile missing from baseline"];
    if (f.length) failed++;
    console.log(`${k} | ${cur.n} | ${cur.mean} | ${cur.p10}/${cur.p50}/${cur.p90} | ${LABELS.map((l) => cur.labels[l]).join("/")} | ${f.length ? `FAIL: ${f.join("; ")}` : "PASS"}`);
  }
  process.exit(failed ? 1 : 0);
}

/** The committed golden baseline: the golden corpus jobs scored per profile at the corpus instant (fixtures only). */
export function goldenBaseline() {
  return { scoreVersion: MATCH_SCORE_VERSION, captured_at: corpus.now, dists: profileDistributions({ captured_at: corpus.now, jobs: corpus.jobs }) };
}

if (process.argv[1] && /score-distribution-check\.ts$/.test(process.argv[1])) main(process.argv);
