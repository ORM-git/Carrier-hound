/**
 * Score/evaluation evidence bundle (checklist rows 12, 43/60, 45, 59, 61, 62, 70, 75). Pure and UNWIRED: nothing
 * imports it, and it changes no score, label, ranking, cache, route or UI. Every function turns caller-supplied
 * fixtures into evidence with a status and a reason. Display/cache consistency is never recommendation quality, and
 * synthetic labels prove harness behaviour only. Budgets and policies are caller-supplied; there are no defaults.
 */
import { evaluateRanking, type Eligibility, type Grade, type JobLabel, type RankingMetrics } from "@/lib/eval/rankingMetrics";
import { percentile } from "@/lib/observability/slo";

export const CONTRACT_VERSION = "score-eval-bundle-v1";

export type EvidenceStatus = "present" | "unknown" | "conflicting" | "blocked";
export interface Evidence<T = unknown> {
  contractVersion: string;
  row: string;
  status: EvidenceStatus;
  reason: string;
  value?: T;
  /** Inputs exactly as supplied. */
  provenance: unknown[];
}

const ev = <T>(row: string, status: EvidenceStatus, reason: string, provenance: unknown[], value?: T): Evidence<T> =>
  ({ contractVersion: CONTRACT_VERSION, row, status, reason, ...(value === undefined ? {} : { value }), provenance });
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Row 61: how a label set was produced. Only the first two can support a quality claim. */
export type LabelMode = "owner_judged" | "blind_rubric" | "synthetic";
export interface LabelSet {
  mode: LabelMode;
  setId: string;
  labels: Array<{ jobId: string; profileKey: string; relevance?: Grade; eligibility?: Eligibility; judgeId?: string }>;
}
const judged = (s: LabelSet | null | undefined) => !!s && (s.mode === "owner_judged" || s.mode === "blind_rubric") && str(s.setId);

// ---------------------------------------------------------------------------------------------------------------
// Row 12 / 61: display label vs recommendation quality

export interface QualityClaim {
  displayConsistency: "consistent" | "inconsistent" | "unknown";
  /** "heuristic" unless an owner-judged or blind-rubric set is supplied; synthetic stays harness_only. */
  labelKind: "heuristic" | "harness_only" | "judged";
  qualityVerdict: "not_measured" | "harness_only" | "measured_on_judged_set";
}

/** Display equality (feed == detail == insights) is consistency evidence only; it never sets a quality verdict. */
export function qualityClaimEvidence(input: { displayScores: Array<number | null>; displayLabel: string | null; labelSet?: LabelSet | null }): Evidence<QualityClaim> {
  const scores = input.displayScores ?? [];
  const displayConsistency = scores.length < 2 || scores.some((s) => !num(s)) ? "unknown" : scores.every((s) => s === scores[0]) ? "consistent" : "inconsistent";
  const set = input.labelSet;
  const labelKind = judged(set) ? "judged" : set?.mode === "synthetic" ? "harness_only" : "heuristic";
  const qualityVerdict = labelKind === "judged" ? "measured_on_judged_set" : labelKind === "harness_only" ? "harness_only" : "not_measured";
  const value: QualityClaim = { displayConsistency, labelKind, qualityVerdict };
  if (labelKind === "heuristic")
    return ev("12", "blocked", "no owner-judged or blind-rubric labels: display label is a heuristic band, quality not measured", [input], value);
  if (labelKind === "harness_only") return ev("12", "present", "synthetic labels prove harness behaviour only, never user quality", [input], value);
  return ev("12", "present", `quality measurable on judged set ${set!.setId} (${set!.mode})`, [input], value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 59: coverage/confidence beside the score, never blended

export function coverageEvidence(input: { score: number | null; coverageRatio?: number | null; inputConfidence?: string | null }) {
  const okRatio = num(input.coverageRatio) && input.coverageRatio >= 0 && input.coverageRatio <= 1;
  const okConf = input.inputConfidence === "high" || input.inputConfidence === "medium" || input.inputConfidence === "low";
  // The score is passed through untouched: coverage never raises, clamps or blends it.
  const value = { score: input.score, coverageRatio: okRatio ? input.coverageRatio! : null, inputConfidence: okConf ? input.inputConfidence! : null };
  if (!okRatio || !okConf) return ev("59", "unknown", "coverageRatio (0-1) or inputConfidence (high|medium|low) missing or invalid", [input], value);
  return ev("59", "present", "coverage reported separately from the score; it is data completeness, not a probability", [input], value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 43 / 60: feed/detail snapshot identity and revision invalidation

export interface ScoreSnapshotRecord {
  surface: "feed" | "detail" | string;
  snapshotId: string;
  jobKey: string;
  profileKey: string;
  score: number | null;
  scorerVersion: string | null;
  /** Caller-supplied fingerprint, e.g. scoreInputRevision(). */
  inputRevision: string | null;
  scoredAt: string | null;
}

export function snapshotRevisionEvidence(a: ScoreSnapshotRecord, b: ScoreSnapshotRecord) {
  const prov = [a, b];
  for (const s of prov)
    if (!s || !str(s.jobKey) || !str(s.profileKey) || !str(s.inputRevision) || !str(s.scorerVersion) || !num(s.score) || !Number.isFinite(Date.parse(String(s.scoredAt))))
      return ev("43/60", "unknown", `${s?.surface ?? "snapshot"} lacks identity, score, scorerVersion, inputRevision or scoredAt`, prov);
  if (a.jobKey !== b.jobKey || a.profileKey !== b.profileKey) return ev("43/60", "unknown", "snapshots are for different job/profile", prov);
  const sameRevision = a.inputRevision === b.inputRevision && a.scorerVersion === b.scorerVersion;
  if (sameRevision && a.score !== b.score) return ev("43/60", "conflicting", "same revision, different score", prov, { sameRevision, invalidated: null });
  if (sameRevision) return ev("43/60", "present", "same revision and score: reusable", prov, { sameRevision, invalidated: null });
  // Revision changed: the older snapshot is invalid even when the number happens to be equal.
  const older = Date.parse(a.scoredAt!) <= Date.parse(b.scoredAt!) ? a : b;
  return ev("43/60", "present", `revision changed${a.score === b.score ? " (score equal by coincidence)" : ""}: ${older.surface} snapshot is stale`, prov,
    { sameRevision, invalidated: older.snapshotId });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 62 / 61: ranking metrics from supplied labels only (wraps the existing #764 harness)

export function rankingQualityEvidence(input: { profileKey: string; ranked: string[]; scores: Array<number | null>; pool: string[]; labelSet?: LabelSet | null }) {
  const set = input.labelSet;
  const prov = [input];
  if (!set || !Array.isArray(set.labels) || !str(set.setId) || !["owner_judged", "blind_rubric", "synthetic"].includes(set.mode))
    return ev("62", "blocked", "no judged label set supplied: NDCG/precision/recall not computed", prov);
  const mine = set.labels.filter((l) => l.profileKey === input.profileKey);
  if (mine.length === 0) return ev("62", "blocked", `label set ${set.setId} has no labels for this profile`, prov);
  const byJob = new Map<string, typeof mine>();
  mine.forEach((l) => byJob.set(l.jobId, [...(byJob.get(l.jobId) ?? []), l]));
  const conflicts = Array.from(byJob.entries()).filter(([, ls]) => ls.some((l) => l.relevance !== ls[0].relevance || l.eligibility !== ls[0].eligibility));
  if (conflicts.length) return ev("62", "conflicting", `conflicting labels for ${conflicts.map(([id]) => id).join(", ")}; all kept`, [input, ...conflicts.flatMap(([, ls]) => ls)]);
  const labels: Record<string, JobLabel> = {};
  byJob.forEach(([l], id) => (labels[id] = { relevance: l.relevance, eligibility: l.eligibility }));
  const metrics: RankingMetrics = evaluateRanking(input.ranked, input.scores, labels, input.pool);
  const claim = set.mode === "synthetic" ? "harness_only" : "measured_on_judged_set";
  return ev("62", "present", set.mode === "synthetic" ? "synthetic labels: metrics test the harness, not user quality" : `metrics on ${set.mode} set ${set.setId}`,
    prov, { labelMode: set.mode, setId: set.setId, claim, ndcgAt10: metrics.ndcgAtK, precisionAt10: metrics.precisionAtK,
      eligibleRecall: metrics.eligibleRecall, hardFilterViolations: metrics.hardFilterViolations, metrics });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 45 (and row 74): runtime timing fixture vs caller budget. Validates supplied traces; creates no instrumentation.

export interface TimingTrace { traceSource: string; route: string; samplesMs: number[] }
export interface TimingBudget { budgetVersion: string; p50Ms: number; p95Ms: number }

export function runtimeBudgetEvidence(trace: TimingTrace | null | undefined, budget: TimingBudget | null | undefined, row = "45") {
  const prov = [trace, budget];
  if (!budget || !str(budget.budgetVersion) || !num(budget.p50Ms) || !num(budget.p95Ms) || budget.p50Ms <= 0 || budget.p95Ms <= 0)
    return ev(row, "blocked", "no caller budget (budgetVersion, p50Ms, p95Ms > 0): no default budget", prov);
  if (!trace || !str(trace.traceSource) || !str(trace.route) || !Array.isArray(trace.samplesMs))
    return ev(row, "unknown", "timing trace missing traceSource, route or samplesMs", prov);
  const bad = trace.samplesMs.filter((s) => !num(s) || s < 0);
  if (bad.length) return ev(row, "unknown", `${bad.length} invalid timing samples`, prov);
  if (trace.samplesMs.length === 0) return ev(row, "unknown", "no timing samples", prov);
  const p50 = percentile(trace.samplesMs, 50)!, p95 = percentile(trace.samplesMs, 95)!;
  const within = p50 <= budget.p50Ms && p95 <= budget.p95Ms;
  return ev(row, "present", within ? "within budget" : "over budget", prov,
    { n: trace.samplesMs.length, p50Ms: p50, p95Ms: p95, budget, status: within ? "within_budget" : "over_budget" });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 70: cursor identity vs sort order, checked against observed pages

export function cursorOrderEvidence(input: {
  sortKeys: string[];
  cursorKeys: string[];
  records: Array<{ id: string; verified: boolean | null }>;
  /** Ids per page exactly as a paginator returned them. */
  pages: string[][];
}) {
  const prov = [input];
  if (!input.sortKeys?.length || !input.cursorKeys?.length || !Array.isArray(input.records) || !Array.isArray(input.pages))
    return ev("70", "unknown", "sortKeys, cursorKeys, records and pages are required", prov);
  const seen = input.pages.flat();
  const counts = new Map<string, number>();
  seen.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
  const value = {
    leadingSortKey: input.sortKeys[0],
    leadingKeyInCursor: input.cursorKeys.includes(input.sortKeys[0]),
    missingIds: input.records.filter((r) => !counts.has(r.id)).map((r) => r.id),
    duplicateIds: Array.from(counts.entries()).filter(([, n]) => n > 1).map(([id]) => id),
    unverifiedIds: input.records.filter((r) => r.verified !== true).map((r) => r.id),
  };
  const problems = [
    !value.leadingKeyInCursor && `leading sort key "${value.leadingSortKey}" is not in cursor identity`,
    value.missingIds.length && `${value.missingIds.length} records never returned`,
    value.duplicateIds.length && `${value.duplicateIds.length} records returned twice`,
  ].filter(Boolean);
  return problems.length ? ev("70", "conflicting", problems.join("; "), prov, value) : ev("70", "present", "cursor covers sort order; every record returned once", prov, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 75: drift alert INPUTS (no alert is sent). Consumes row 75 drift records (#923) as plain data.

export interface DriftRecordInput {
  status: string;
  jobKey: string;
  profileKey: string;
  reasons: Array<{ code: string; before?: unknown; after?: unknown }>;
  after: Array<{ capturedAt?: string }>;
  judged: { status: string };
}

export function driftAlertInputs(records: DriftRecordInput[] | null | undefined, window: { from: string; to: string } | null | undefined) {
  const prov = [records, window];
  if (!Array.isArray(records)) return ev("75", "blocked", "no row 75 drift records supplied (runtime part blocked on #923)", prov);
  const from = Date.parse(String(window?.from)), to = Date.parse(String(window?.to));
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return ev("75", "unknown", "drift window (from < to) is required", prov);
  const inWindow = records.filter((r) => r.after?.some((s) => { const t = Date.parse(String(s.capturedAt)); return t >= from && t < to; }));
  const has = (code: string) => inWindow.filter((r) => r.reasons?.some((x) => x.code === code));
  return ev("75", "present", "separate alert inputs; nothing is sent", prov, {
    window: { from: window!.from, to: window!.to, records: inWindow.length },
    scorerVersionMismatch: has("scorer_version").map((r) => ({ jobKey: r.jobKey, profileKey: r.profileKey })),
    changedInWindow: inWindow.filter((r) => r.status === "changed").length,
    conflicting: inWindow.filter((r) => r.status === "conflicting").length,
    judgedEvidence: inWindow.filter((r) => r.judged?.status === "supplied").length === 0
      ? { status: "blocked", reason: "no judged relevance supplied" }
      : { status: "present", records: inWindow.filter((r) => r.judged?.status === "supplied").length },
  });
}
