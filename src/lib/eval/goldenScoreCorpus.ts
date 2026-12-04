/**
 * Row 75: frozen golden score corpus. Fixture jobs x fixture profiles are scored with the real scorers at a fixed
 * instant; the expected scores and labels live in __fixtures__/golden-score-corpus.json. Any score or label change
 * without a MATCH_SCORE_VERSION bump fails src/lib/eval/__tests__/goldenScoreCorpus.test.ts with a readable diff.
 * Regenerate after an intended bump: npx tsx scripts/golden-score-corpus.ts --write
 * Offline only: nothing in the app imports this.
 */
import { scoreJobRecommendation, type JobScoringCandidate, type OnboardingAnswers } from "@/lib/jobs/recommendations";
import { computeFitDiagnostics, gradeForScore, toFitInput } from "@/lib/matcher/scoring";
import type { CandidateProfile } from "@/lib/resume/types";

export interface GoldenProfile { key: string; answers: OnboardingAnswers; candidate: CandidateProfile }
export interface GoldenJob extends JobScoringCandidate { id: string; title: string }
export interface GoldenRow { job: string; profile: string; score: number; label: string; fitScore: number; fitLabel: string }
export interface GoldenCorpus { scoreVersion: number; now: string; jobs: GoldenJob[]; profiles: GoldenProfile[]; expected: GoldenRow[] }

type Scorer = typeof scoreJobRecommendation;
type Fit = typeof computeFitDiagnostics;

/** Label exactly as the shared score is graded for display (withSharedScore: round, clamp 0-100, gradeForScore). */
const label = (s: number) => gradeForScore(Math.max(0, Math.min(100, Math.round(s))));

export function computeGolden(c: Pick<GoldenCorpus, "now" | "jobs" | "profiles">, score: Scorer = scoreJobRecommendation, fit: Fit = computeFitDiagnostics): GoldenRow[] {
  const now = Date.parse(c.now);
  const rows: GoldenRow[] = [];
  for (const j of c.jobs) {
    const fitInput = toFitInput({ id: j.id, title: j.title, company: j.company ?? undefined, location: j.location ?? undefined, remote: j.remote ?? undefined,
      remoteScope: j.remote_scope ?? undefined, category: j.category ?? undefined, skills: j.skills, description: j.description, salary: j.salary_text });
    for (const p of c.profiles) {
      const s = score(j, p.answers, now).score;
      const f = fit(p.candidate, fitInput);
      rows.push({ job: j.id, profile: p.key, score: s, label: label(s), fitScore: f.score, fitLabel: f.scoreGrade });
    }
  }
  return rows;
}

/** One readable line per (job, profile) whose score or label moved, plus missing/extra pairs. Empty = no drift. */
export function diffGolden(expected: GoldenRow[], actual: GoldenRow[]): string[] {
  const key = (r: GoldenRow) => `${r.job} x ${r.profile}`;
  const act = new Map(actual.map((r) => [key(r), r]));
  const out: string[] = [];
  for (const e of expected) {
    const a = act.get(key(e));
    act.delete(key(e));
    if (!a) { out.push(`${key(e)}: missing from current run`); continue; }
    const parts: string[] = [];
    if (a.score !== e.score) parts.push(`score ${e.score} -> ${a.score}`);
    if (a.label !== e.label) parts.push(`label ${e.label} -> ${a.label}`);
    if (a.fitScore !== e.fitScore) parts.push(`fitScore ${e.fitScore} -> ${a.fitScore}`);
    if (a.fitLabel !== e.fitLabel) parts.push(`fitLabel ${e.fitLabel} -> ${a.fitLabel}`);
    if (parts.length) out.push(`${key(e)}: ${parts.join(", ")}`);
  }
  for (const k of Array.from(act.keys())) out.push(`${k}: not in the golden file`);
  return out;
}

/**
 * The rule: drift is allowed only with a MATCH_SCORE_VERSION bump. A golden file ahead of the code is always an error.
 * shortcut: a bump excuses drift until someone regenerates the file; regenerate in the same PR as the bump.
 */
export function goldenGate(fixtureVersion: number, codeVersion: number, diff: string[]): { ok: boolean; message: string } {
  if (fixtureVersion > codeVersion) return { ok: false, message: `golden file is v${fixtureVersion} but MATCH_SCORE_VERSION is ${codeVersion}` };
  if (fixtureVersion < codeVersion) return { ok: true, message: `MATCH_SCORE_VERSION bumped to ${codeVersion}: regenerate with npx tsx scripts/golden-score-corpus.ts --write` };
  if (diff.length === 0) return { ok: true, message: "no drift" };
  return { ok: false, message: `score drift without a MATCH_SCORE_VERSION bump (${diff.length} pairs):\n${diff.join("\n")}` };
}
