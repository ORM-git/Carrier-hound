/**
 * Durable score snapshot prototype (row 43 remainder, row 75 runtime path). OFFLINE ONLY: fixture JSON in, JSON out.
 * Nothing in src/ imports it, there is no storage, queue, network, database or env access, and the scorer is called
 * read-only. Format and field citations: docs/proposed/score_snapshot_format.md.
 *
 *   tsx scripts/score-snapshot-capture.ts capture --inputs scripts/fixtures/score_drift/inputs.json --out-dir scripts/fixtures/score_snapshots
 *   tsx scripts/score-snapshot-capture.ts replay  --capture <capture.json>
 *   tsx scripts/score-snapshot-capture.ts compare --before <capture.json> --after <capture.json>
 */
import fs from "node:fs";
import path from "node:path";
import { MATCH_SCORE_VERSION, fnv1aHex, scoreInputRevision } from "../src/lib/matcher/scoring";
import { recencyPoints, scoreJobRecommendation, type OnboardingAnswers } from "../src/lib/jobs/recommendations";
import { sharedDisplayScore } from "../src/lib/jobs/displayScore";
import type { RecordInputs, SnapshotSet } from "./score-drift-metrics";

export const SNAPSHOT_SCHEMA_VERSION = "score-snapshot-v1";

// scoring.ts SCORE_INPUT_COLUMNS / PAID_SCORE_INPUT_COLUMNS (hashed into the revision), plus the columns the scorer
// reads but the revision does not hash: country (recommendations.ts region match) and the recency fallbacks.
const FREE_INPUTS = ["title", "location", "remote", "remote_scope", "remote_eligibility", "job_type", "category", "country_code", "posted_at"];
const PAID_INPUTS = ["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"];
const UNHASHED_READ_INPUTS = ["country", "created_at", "first_seen_at"];
const PAID_STRIP = { description: undefined, skills: undefined, salary_text: undefined, salary_min: undefined, salary_max: undefined, currency: undefined };

export interface ScoreSnapshotRecord {
  schemaVersion: string;
  jobId: string;
  profileFingerprint: string;
  tier: "p" | "f";
  scorerVersion: number;
  score: number | null;
  scoreRevision: string;
  referenceInstant: string;
  recencyPoints: number;
  explanation: { breakdown: Record<string, number>; reasons: string[] };
  /** Column values the scorer read for this tier, as given (missing columns stay absent). */
  scoreInputs: Record<string, unknown>;
}
export interface Capture { captureId: string; schemaVersion: string; profiles: Record<string, OnboardingAnswers>; records: ScoreSnapshotRecord[] }

/** Stable JSON (sorted keys) so the fingerprint does not depend on property order. */
const stable = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(stable).join(",")}]`
    : v && typeof v === "object" ? `{${Object.keys(v).sort().filter((k) => (v as any)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(",")}}`
      : JSON.stringify(v ?? null);
// shortcut: derived offline, not a stored server version (none exists today); replace when the owner picks one.
export const profileFingerprint = (a: OnboardingAnswers) => `pf.${fnv1aHex(stable(a))}`;

export function captureOne(row: Record<string, unknown>, answers: OnboardingAnswers, tier: "p" | "f", now: number): ScoreSnapshotRecord {
  const isPro = tier === "p";
  const cols = [...FREE_INPUTS, ...(isPro ? PAID_INPUTS : []), ...UNHASHED_READ_INPUTS];
  const { breakdown, reasons } = scoreJobRecommendation((isPro ? row : { ...row, ...PAID_STRIP }) as any, answers, now);
  return {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    jobId: String(row.id),
    profileFingerprint: profileFingerprint(answers),
    tier,
    scorerVersion: MATCH_SCORE_VERSION,
    score: sharedDisplayScore(row, answers, isPro, now),
    scoreRevision: scoreInputRevision(row, isPro, now),
    referenceInstant: new Date(now).toISOString(),
    recencyPoints: recencyPoints(row as any, now),
    explanation: { breakdown: { ...breakdown } as Record<string, number>, reasons: [...reasons] },
    scoreInputs: Object.fromEntries(cols.filter((c) => c in row).map((c) => [c, row[c]])),
  };
}

/** One capture per inputs.sets entry, each at its single reference instant (the #759 rule). */
export function capture(inputs: RecordInputs): Capture[] {
  const profiles = Object.fromEntries(Object.values(inputs.profiles).map((a) => [profileFingerprint(a), a]));
  return inputs.sets.map((set) => {
    const now = Date.parse(set.referenceInstant);
    if (!Number.isFinite(now)) throw new Error(`invalid referenceInstant for ${set.snapshotSetId}`);
    const records = Object.entries(inputs.jobs).flatMap(([key, base]) => {
      const row = { ...base, ...(set.jobOverrides?.[key] ?? {}) };
      return Object.values(inputs.profiles).flatMap((a) => (["p", "f"] as const).map((t) => captureOne(row, a, t, now)));
    });
    return { captureId: set.snapshotSetId, schemaVersion: SNAPSHOT_SCHEMA_VERSION, profiles, records };
  });
}

export type ReplayStatus = "reproducible" | "not_reproducible" | "incomplete";
/** Re-scores a stored record from its own stored inputs and instant. Any difference is reported by field name. */
export function replay(rec: ScoreSnapshotRecord, profiles: Record<string, OnboardingAnswers>): { status: ReplayStatus; jobId: string; diff: string[]; detail?: string } {
  const answers = profiles[rec.profileFingerprint];
  const now = Date.parse(rec.referenceInstant);
  if (rec.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) return { status: "incomplete", jobId: rec.jobId, diff: [], detail: `unknown schema ${rec.schemaVersion}` };
  if (!answers || !Number.isFinite(now) || !rec.scoreInputs) return { status: "incomplete", jobId: rec.jobId, diff: [], detail: "profile, instant or inputs missing" };
  if (profileFingerprint(answers) !== rec.profileFingerprint) return { status: "incomplete", jobId: rec.jobId, diff: [], detail: "stored profile does not match its fingerprint" };
  const again = captureOne({ id: rec.jobId, ...rec.scoreInputs }, answers, rec.tier, now);
  const diff = (["scorerVersion", "score", "scoreRevision", "recencyPoints", "explanation"] as const).filter((k) => JSON.stringify(again[k]) !== JSON.stringify(rec[k]));
  return { status: diff.length ? "not_reproducible" : "reproducible", jobId: rec.jobId, diff };
}

const pairKey = (r: ScoreSnapshotRecord) => JSON.stringify([r.jobId, r.profileFingerprint, r.tier]);
const HASHED = new Set([...FREE_INPUTS, ...PAID_INPUTS]);

/**
 * Cross-time comparison of two captures. Causes are named only from stored evidence: changed input columns,
 * changed recency points, or a scorer version change. Same revision with a changed score is a row 43 violation; when
 * an unhashed input (e.g. country) changed, it is named, otherwise the cause stays "unknown".
 */
export function compareCaptures(before: Capture, after: Capture) {
  const b = new Map(before.records.map((r) => [pairKey(r), r]));
  const out = { unchanged: 0, invalidated: [] as any[], overInvalidated: 0, violations: [] as any[], scorerVersionChanged: 0, beforeOnly: 0, afterOnly: 0 };
  const seen = new Set<string>();
  for (const a of after.records) {
    const p = b.get(pairKey(a));
    if (!p) { out.afterOnly++; continue; }
    seen.add(pairKey(a));
    if (p.scorerVersion !== a.scorerVersion) { out.scorerVersionChanged++; continue; }
    const cols = Array.from(new Set([...Object.keys(p.scoreInputs), ...Object.keys(a.scoreInputs)])).sort();
    const changed = cols.filter((c) => JSON.stringify(p.scoreInputs[c]) !== JSON.stringify(a.scoreInputs[c]));
    const causes = [...changed, ...(p.recencyPoints !== a.recencyPoints ? ["recencyPoints"] : [])];
    const scoreMoved = p.score !== a.score;
    const id = { jobId: a.jobId, profileFingerprint: a.profileFingerprint, tier: a.tier, scoreBefore: p.score, scoreAfter: a.score };
    if (p.scoreRevision === a.scoreRevision) {
      if (!scoreMoved) out.unchanged++;
      else out.violations.push({ ...id, scoreRevision: a.scoreRevision, unhashedCauses: changed.filter((c) => !HASHED.has(c)), cause: changed.some((c) => !HASHED.has(c)) ? "unhashed_input" : "unknown" });
    } else if (scoreMoved) out.invalidated.push({ ...id, causes });
    else out.overInvalidated++;
  }
  out.beforeOnly = Array.from(b.keys()).filter((k) => !seen.has(k)).length;
  return out;
}

/** Bridge to the #1038 drift metrics: a capture is a superset of a drift SnapshotSet. */
export function toDriftSet(c: Capture, profileKeyOf: (fp: string) => string = (fp) => fp): SnapshotSet {
  return {
    snapshotSetId: c.captureId,
    capturedAt: c.records[0]?.referenceInstant ?? "",
    scorerVersion: c.records[0]?.scorerVersion ?? MATCH_SCORE_VERSION,
    records: c.records.map((r) => ({ jobKey: r.jobId, profileKey: profileKeyOf(r.profileFingerprint), tier: r.tier, score: r.score, scoreRevision: r.scoreRevision, referenceInstant: r.referenceInstant, breakdown: r.explanation.breakdown })),
  };
}

/**
 * Owner decisions of 2 Dec 2026 (docs/proposed/score_snapshot_format.md): production keeps derived data only (job ids,
 * scores, profile fingerprint, plus scoreRevision / scorerVersion / tier for the counters), never raw answers or
 * responses; 1% sampling by user/job/day hash; /api/jobs/recommended only (search later); 30-day retention; a user's
 * snapshots go when the account goes. Offline prototype of those rules; nothing here writes anywhere.
 */
export interface ProductionSnapshot {
  /** Implied by the cascade-delete decision: the key the delete runs on. */
  userId: string;
  jobId: string;
  profileFingerprint: string;
  score: number | null;
  scoreRevision: string;
  scorerVersion: number;
  tier: "p" | "f";
  /** Implied by the 30-day retention decision: the age it is measured from. */
  capturedAt: string;
}
export const PRODUCTION_ROUTE = "/api/jobs/recommended";
export const SAMPLE_RATE = 0.01;
export const RETENTION_DAYS = 30;

export function toProductionSnapshot(rec: ScoreSnapshotRecord, userId: string): ProductionSnapshot {
  return {
    userId, jobId: rec.jobId, profileFingerprint: rec.profileFingerprint, score: rec.score,
    scoreRevision: rec.scoreRevision, scorerVersion: rec.scorerVersion, tier: rec.tier, capturedAt: rec.referenceInstant,
  };
}

/** Production rows into the #1038 drift metrics. No breakdown is stored, so per-feature shift stays empty by design. */
export function productionToDriftSet(rows: ProductionSnapshot[], snapshotSetId: string): SnapshotSet {
  return {
    snapshotSetId, capturedAt: rows[0]?.capturedAt ?? "", scorerVersion: rows[0]?.scorerVersion ?? MATCH_SCORE_VERSION,
    records: rows.map((r) => ({ jobKey: r.jobId, profileKey: `${r.userId}/${r.profileFingerprint}`, tier: r.tier, score: r.score, scoreRevision: r.scoreRevision, referenceInstant: r.capturedAt, breakdown: {} })),
  };
}

// shortcut: deterministic hash sampling (same user/job/day is always in or out, so one day's captures are comparable);
// the owner set the 1% rate, not the method. Swap for another method if the owner prefers.
export function sampledForCapture(userId: string, jobId: string, day: string, rate = SAMPLE_RATE): boolean {
  return parseInt(fnv1aHex(`${userId}|${jobId}|${day}`), 16) / 0x100000000 < rate;
}

/** Keeps snapshots no older than RETENTION_DAYS at `now`; unparseable timestamps are dropped, never kept forever. */
export function retained(rows: ProductionSnapshot[], now: number, days = RETENTION_DAYS): ProductionSnapshot[] {
  return rows.filter((r) => {
    const t = Date.parse(r.capturedAt);
    return Number.isFinite(t) && now - t <= days * 86400e3;
  });
}

/** Account deletion: every snapshot of that user goes (the cascade on user id). */
export const afterAccountDeletion = (rows: ProductionSnapshot[], userId: string) => rows.filter((r) => r.userId !== userId);

const arg = (argv: string[], n: string) => (argv.indexOf(n) >= 0 ? argv[argv.indexOf(n) + 1] : undefined);
const readJson = (p: string) => JSON.parse(fs.readFileSync(p, "utf8"));

export function main(argv: string[]): string {
  const [cmd] = argv;
  if (cmd === "capture") {
    const inputs = arg(argv, "--inputs"), outDir = arg(argv, "--out-dir");
    if (!inputs || !outDir) throw new Error("capture needs --inputs and --out-dir");
    const caps = capture(readJson(inputs));
    for (const c of caps) fs.writeFileSync(path.join(outDir, `capture-${c.captureId}.json`), JSON.stringify(c, null, 2) + "\n");
    return caps.map((c) => `capture-${c.captureId}: ${c.records.length} records`).join("\n");
  }
  if (cmd === "replay") {
    const file = arg(argv, "--capture");
    if (!file) throw new Error("replay needs --capture");
    const c: Capture = readJson(file);
    const results = c.records.map((r) => replay(r, c.profiles));
    return JSON.stringify({ captureId: c.captureId, total: results.length, reproducible: results.filter((r) => r.status === "reproducible").length, problems: results.filter((r) => r.status !== "reproducible") }, null, 2);
  }
  if (cmd === "compare") {
    const bf = arg(argv, "--before"), af = arg(argv, "--after");
    if (!bf || !af) throw new Error("compare needs --before and --after");
    return JSON.stringify(compareCaptures(readJson(bf), readJson(af)), null, 2);
  }
  throw new Error("usage: score-snapshot-capture.ts capture|replay|compare (see file header)");
}

if (process.argv[1] && /score-snapshot-capture\.ts$/.test(process.argv[1])) {
  try {
    console.log(main(process.argv.slice(2)));
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
}
