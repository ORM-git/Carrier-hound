/**
 * Row 75: score distribution vs a saved baseline. Offline; no network, no DB (the owner runs the SELECT-only SQL in
 * docs/proposed/row75_score_distribution.READONLY.sql and saves its JSON cell).
 *   npx tsx scripts/score-distribution-check.ts --sample s.json --save-baseline base.json
 *   npx tsx scripts/score-distribution-check.ts --sample s.json --baseline base.json --mean-tol 3 --share-tol 5 --p50-tol 5
 * Scores every sampled job for each golden profile with the real scorer at the sample's captured_at.
 * PASS rule (per profile): |mean delta| <= mean-tol AND |p50 delta| <= p50-tol AND every label share within share-tol
 * percentage points. Tolerances are required: no defaults. Exit 0 PASS, 1 FAIL, 2 bad usage/input.
 * Note: a FAIL can be inventory change OR scorer change; the golden corpus test isolates the scorer.
 */
import * as fs from "node:fs";
import corpus from "../src/lib/eval/__fixtures__/golden-score-corpus.json";
import { scoreJobRecommendation } from "../src/lib/jobs/recommendations";
import { gradeForScore, MATCH_SCORE_VERSION } from "../src/lib/matcher/scoring";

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

export function profileDistributions(sample: { captured_at: string; jobs: any[] }): Record<string, Dist> {
  const now = Date.parse(sample.captured_at);
  return Object.fromEntries(corpus.profiles.map((p) => [p.key, distribution(sample.jobs.map((j) => scoreJobRecommendation(j, p.answers as any, now).score))]));
}

function main(argv: string[]) {
  const arg = (n: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const bad = (m: string): never => { console.error(m); process.exit(2); };
  const samplePath = arg("--sample") ?? bad("--sample required");
  const raw = JSON.parse(fs.readFileSync(samplePath, "utf8"));
  const sample = raw.sample ?? raw;
  if (!sample?.captured_at || !Array.isArray(sample.jobs) || !sample.jobs.length) bad("sample needs captured_at and a non-empty jobs array");
  const dists = profileDistributions(sample);
  const save = arg("--save-baseline");
  if (save) {
    fs.writeFileSync(save, JSON.stringify({ scoreVersion: MATCH_SCORE_VERSION, captured_at: sample.captured_at, dists }, null, 2) + "\n");
    console.log(`baseline saved (${sample.jobs.length} jobs, MATCH_SCORE_VERSION ${MATCH_SCORE_VERSION}) -> ${save}`);
    return;
  }
  const basePath = arg("--baseline") ?? bad("--baseline or --save-baseline required");
  const t = { mean: Number(arg("--mean-tol")), share: Number(arg("--share-tol")), p50: Number(arg("--p50-tol")) };
  if (![t.mean, t.share, t.p50].every((x) => Number.isFinite(x) && x >= 0)) bad("--mean-tol --share-tol --p50-tol required (no defaults)");
  const base = JSON.parse(fs.readFileSync(basePath, "utf8"));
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

if (process.argv[1] && /score-distribution-check\.ts$/.test(process.argv[1])) main(process.argv);
