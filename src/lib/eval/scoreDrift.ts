/**
 * Row 75 offline score drift evidence contract. Pure and UNWIRED: nothing imports it, and there is no drift job,
 * no live snapshot store and no judged relevance set behind it. It compares caller-supplied score snapshots and
 * reports drift with reason codes ONLY where both snapshots supply the evidence. A score delta alone never
 * produces a cause. The delta tolerance is caller policy; there is no default.
 *
 * inputRevision is the caller's fingerprint, e.g. scoreInputRevision() from src/lib/matcher/scoring.ts.
 */

export const CONTRACT_VERSION = "row75-score-drift-v1";

export interface ScoreSnapshot {
  snapshotId: string;
  capturedAt: string;
  jobKey: string;
  profileKey: string;
  score: number | null;
  scorerVersion: string | null;
  inputRevision: string | null;
  /** Optional evidence. A field counts only when BOTH snapshots supply it (not undefined). */
  salaryPeriod?: string | null;
  recencyTier?: string | number | null;
  referenceInstant?: string | null;
  /** Names of ranking inputs present when scored. */
  coverage?: string[] | null;
  /** Caller-supplied judged relevance evidence. Never invented here. */
  judgedLabel?: string | number | null;
  judgedSetId?: string | null;
  /** Raw provenance, passed through unchanged. */
  provenance?: Record<string, unknown>;
}

export interface DriftPolicy {
  policyVersion: string;
  /** |after - before| <= this is unchanged. 0 means any difference is a change. */
  scoreDeltaTolerance: number;
}

export type ReasonCode =
  | "input_revision" | "salary_period" | "recency_tier" | "coverage_change" | "scorer_version" | "judged_set_change" | "unknown";

export interface DriftReason {
  code: ReasonCode;
  field?: string;
  before?: unknown;
  after?: unknown;
}

export interface DriftRecord {
  status: "unchanged" | "changed" | "unknown" | "conflicting";
  jobKey: string;
  profileKey: string;
  detail: string;
  /** Exact snapshots as supplied (every record when conflicting). */
  before: ScoreSnapshot[];
  after: ScoreSnapshot[];
  scoreBefore: number | null;
  scoreAfter: number | null;
  delta: number | null;
  reasons: DriftReason[];
  judged: { status: "not_supplied" } | { status: "supplied"; before: unknown; after: unknown; beforeSet: unknown; afterSet: unknown };
}

export interface DriftResult {
  contractVersion: string;
  policyVersion: string | null;
  status: "ok" | "invalid";
  reason?: string;
  records: DriftRecord[];
}

const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const sortedCoverage = (c: unknown) => (Array.isArray(c) ? [...c].map(String).sort() : c);

/** Compares a previous and a current snapshot that the caller paired for one (jobKey, profileKey). */
function compare(prev: ScoreSnapshot | undefined, cur: ScoreSnapshot | undefined, policy: DriftPolicy, jobKey: string, profileKey: string): DriftRecord {
  const base = {
    jobKey, profileKey, before: prev ? [prev] : [], after: cur ? [cur] : [],
    scoreBefore: num(prev?.score) ? prev!.score : null, scoreAfter: num(cur?.score) ? cur!.score : null,
    delta: null as number | null, reasons: [] as DriftReason[],
    judged: { status: "not_supplied" } as DriftRecord["judged"],
  };
  const unknown = (detail: string): DriftRecord => ({ ...base, status: "unknown", detail });
  if (!prev) return unknown("no previous snapshot");
  if (!cur) return unknown("no current snapshot");
  if (prev.judgedLabel !== undefined || cur.judgedLabel !== undefined || prev.judgedSetId !== undefined || cur.judgedSetId !== undefined)
    base.judged = { status: "supplied", before: prev.judgedLabel, after: cur.judgedLabel, beforeSet: prev.judgedSetId, afterSet: cur.judgedSetId };
  if (base.scoreBefore === null || base.scoreAfter === null) return unknown("score is missing or not a finite number");
  if (!str(prev.inputRevision) || !str(cur.inputRevision)) return unknown("input fingerprint (inputRevision) is missing");
  if (!str(prev.scorerVersion) || !str(cur.scorerVersion)) return unknown("scorer version is missing");

  base.delta = base.scoreAfter - base.scoreBefore;
  if (Math.abs(base.delta) <= policy.scoreDeltaTolerance)
    return { ...base, status: "unchanged", detail: `|delta| ${Math.abs(base.delta)} <= tolerance ${policy.scoreDeltaTolerance}` };

  const reasons: DriftReason[] = [];
  const diff = (code: ReasonCode, field: keyof ScoreSnapshot, norm: (v: unknown) => unknown = (v) => v) => {
    const a = prev[field], b = cur[field];
    if (a !== undefined && b !== undefined && !same(norm(a), norm(b))) reasons.push({ code, field, before: a, after: b });
  };
  diff("scorer_version", "scorerVersion");
  diff("input_revision", "inputRevision");
  diff("salary_period", "salaryPeriod");
  diff("recency_tier", "recencyTier");
  diff("recency_tier", "referenceInstant");
  diff("coverage_change", "coverage", sortedCoverage);
  diff("judged_set_change", "judgedSetId");
  diff("judged_set_change", "judgedLabel");
  if (reasons.length === 0) reasons.push({ code: "unknown" });
  return { ...base, reasons, status: "changed", detail: `score ${base.scoreBefore} -> ${base.scoreAfter}` };
}

/** Pairs snapshots by (jobKey, profileKey). Duplicate non-identical snapshots for one key are conflicting. */
export function evaluateScoreDrift(previous: ScoreSnapshot[], current: ScoreSnapshot[], policy: unknown): DriftResult {
  const p = policy as DriftPolicy | null;
  const out: DriftResult = { contractVersion: CONTRACT_VERSION, policyVersion: str(p?.policyVersion) ? p!.policyVersion : null, status: "ok", records: [] };
  if (!str(p?.policyVersion) || !num(p!.scoreDeltaTolerance) || p!.scoreDeltaTolerance < 0)
    return { ...out, status: "invalid", reason: "policy needs policyVersion and a finite scoreDeltaTolerance >= 0 (no default)" };
  if (!Array.isArray(previous) || !Array.isArray(current)) return { ...out, status: "invalid", reason: "previous and current must be arrays" };

  const groups = new Map<string, { jobKey: string; profileKey: string; prev: ScoreSnapshot[]; cur: ScoreSnapshot[] }>();
  const add = (s: ScoreSnapshot, side: "prev" | "cur") => {
    const jobKey = str(s?.jobKey) ? s.jobKey : "", profileKey = str(s?.profileKey) ? s.profileKey : "";
    const k = JSON.stringify([jobKey, profileKey]);
    if (!groups.has(k)) groups.set(k, { jobKey, profileKey, prev: [], cur: [] });
    groups.get(k)![side].push(s);
  };
  previous.forEach((s) => add(s, "prev"));
  current.forEach((s) => add(s, "cur"));

  groups.forEach(({ jobKey, profileKey, prev, cur }) => {
    if (!jobKey || !profileKey) {
      out.records.push({ ...compare(undefined, undefined, p!, jobKey, profileKey), before: prev, after: cur, detail: "snapshot identity (jobKey/profileKey) is missing" });
      return;
    }
    // Exact repeats of one snapshot are harmless; differing records for one identity are kept, never averaged.
    const distinct = (xs: ScoreSnapshot[]) => xs.filter((x, i) => xs.findIndex((y) => same(x, y)) === i);
    const dp = distinct(prev), dc = distinct(cur);
    if (dp.length > 1 || dc.length > 1) {
      out.records.push({
        status: "conflicting", jobKey, profileKey, detail: "more than one distinct snapshot for this job/profile",
        before: prev, after: cur, scoreBefore: null, scoreAfter: null, delta: null, reasons: [], judged: { status: "not_supplied" },
      });
      return;
    }
    out.records.push(compare(dp[0], dc[0], p!, jobKey, profileKey));
  });
  return out;
}
