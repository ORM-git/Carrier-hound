/**
 * Retrieval/matching evidence gaps (checklist rows 59, 62, 68, 71). Pure and UNWIRED: nothing imports it; it writes,
 * caches, deletes, fetches and ranks nothing. It fills only the gaps left by open PRs #934 (rows 59/61/62) and #935
 * (rows 63-71); row 66 union is #935's unionRetrievers and is not rebuilt here. Every time, hash and version is
 * caller-supplied; there is no "now" and no default policy. Fixture results never show live coverage or ranking quality.
 * See docs/proposed/retrieval_evidence_schema.md.
 */
import { evaluateRanking, K, type JobLabel, type RankingMetrics } from "@/lib/eval/rankingMetrics";

export const CONTRACT_VERSION = "retrieval-evidence-v1";

// shortcut: same shape as EvidenceState/SourceRef in #938 dataEvidence.ts; import from there once #938 merges.
export type EvidenceState = "present" | "unknown" | "conflicting" | "stale" | "blocked";
export interface SourceRef { source: string; sourceRowId: string; observedAt: string; mappingVersion: string }

export interface Evidence<T> { contractVersion: string; row: string; state: EvidenceState; reason: string; value?: T }

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);
const refOk = (r: SourceRef | undefined) => !!r && str(r.source) && str(r.sourceRowId) && Number.isFinite(time(r.observedAt)) && str(r.mappingVersion);
const ev = <T>(row: string, state: EvidenceState, reason: string, value?: T): Evidence<T> =>
  ({ contractVersion: CONTRACT_VERSION, row, state, reason, ...(value === undefined ? {} : { value }) });

// ---------------------------------------------------------------------------------------------------------------
// Row 59: coverage-aware fit confidence. Confidence = share of required fields with present, sourced evidence.
// It is data completeness, not a calibrated probability, and it never touches the score.

export interface FieldCoverage { state: EvidenceState; ref?: SourceRef }

export function coverageConfidence(input: { score: number | null; required: string[]; fields: Record<string, FieldCoverage | undefined> }) {
  const required = Array.isArray(input?.required) ? Array.from(new Set(input.required.filter(str))) : [];
  const score = input?.score ?? null;
  if (required.length === 0) return ev("59", "blocked", "no required field list supplied", { score, confidence: null });
  const byState: Record<EvidenceState, string[]> = { present: [], unknown: [], conflicting: [], stale: [], blocked: [] };
  for (const f of required) {
    const c = input.fields?.[f];
    // present without a complete source reference is not evidence
    byState[c?.state === "present" && !refOk(c.ref) ? "unknown" : (c?.state ?? "unknown")].push(f);
  }
  const confidence = byState.present.length / required.length;
  const value = { score, confidence, claim: "data_completeness_not_probability" as const, coverage: byState };
  if (confidence === 1) return ev("59", "present", "every required field has present, sourced evidence", value);
  return ev("59", "unknown", `confidence lowered: ${required.length - byState.present.length}/${required.length} required field(s) not present`, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 62: NDCG@10 over SUPPLIED judgments only (math is the existing rankingMetrics harness).

/** Only owner_judged may support a measured claim; everything else exercises the harness. */
export type JudgmentSource = "owner_judged" | "synthetic" | "fixture";
export interface JudgmentSet { setId: string; source: JudgmentSource; labels: Record<string, JobLabel> }

export function ndcgAt10Evidence(input: { ranked: string[]; scores: Array<number | null>; pool: string[]; judgments?: JudgmentSet | null }) {
  const j = input?.judgments;
  if (!j || !str(j.setId) || !j.labels || Object.keys(j.labels).length === 0)
    return ev<{ ndcgAt10: null }>("62", "blocked", "no supplied judgments: judged ranking data is owner-gated; NDCG@10 not computed", { ndcgAt10: null });
  if (!["owner_judged", "synthetic", "fixture"].includes(j.source))
    return ev<{ ndcgAt10: null }>("62", "blocked", `unrecognised judgment source "${String(j.source)}"; not counted`, { ndcgAt10: null });
  const metrics: RankingMetrics = evaluateRanking(input.ranked, input.scores, j.labels, input.pool);
  const claim = j.source === "owner_judged" ? "measured_on_supplied_set" : "harness_only";
  const value = { setId: j.setId, source: j.source, claim, k: K, ndcgAt10: metrics.ndcgAtK, metrics };
  if (metrics.ndcgAtK === null) return ev("62", "unknown", `NDCG@10 undefined: ${metrics.undefinedReasons.join("; ")}`, value);
  return ev("62", "present", claim === "harness_only" ? `${j.source} judgments: tests the harness, not ranking quality` : `measured on supplied set ${j.setId}; not production quality`, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 68: precomputed ranked snapshot staleness, from caller-supplied hashes, versions and timestamps only.

export interface RankedSnapshot {
  snapshotId: string;
  inputsHash: string;
  /** Caller-supplied; never "now" from this module. */
  computedAt: string;
  retrieverVersions: Record<string, string>;
  rowCount: number;
  contractVersion: string;
}
export interface SnapshotPolicy { now: string; maxAgeMs: number; currentInputsHash: string; currentRetrieverVersions: Record<string, string> }

const versionsKey = (v: Record<string, string> | undefined) => JSON.stringify(Object.entries(v ?? {}).sort(([a], [b]) => a.localeCompare(b)));

export function snapshotState(s: RankedSnapshot | null | undefined, p: SnapshotPolicy | null | undefined): Evidence<{ snapshotId: string | null }> {
  const id = { snapshotId: str(s?.snapshotId) ? s!.snapshotId : null };
  const gaps = [
    !str(s?.snapshotId) && "snapshotId", !str(s?.inputsHash) && "inputsHash", !Number.isFinite(time(s?.computedAt)) && "computedAt",
    !(s?.retrieverVersions && Object.keys(s.retrieverVersions).length) && "retrieverVersions",
    !(Number.isSafeInteger(s?.rowCount) && s!.rowCount >= 0) && "rowCount", !str(s?.contractVersion) && "contractVersion",
  ].filter(Boolean);
  if (gaps.length) return ev("68", "unknown", `snapshot missing: ${gaps.join(", ")}`, id);
  if (!p || !Number.isFinite(time(p.now)) || !(p.maxAgeMs > 0) || !str(p.currentInputsHash) || !p.currentRetrieverVersions)
    return ev("68", "blocked", "policy needs now, maxAgeMs > 0, currentInputsHash and currentRetrieverVersions", id);
  if (time(s!.computedAt) > time(p.now)) return ev("68", "conflicting", "computedAt is after the supplied now", id);
  if (s!.inputsHash !== p.currentInputsHash) return ev("68", "stale", "inputsHash differs from currentInputsHash", id);
  if (versionsKey(s!.retrieverVersions) !== versionsKey(p.currentRetrieverVersions)) return ev("68", "stale", "retrieverVersions differ from current", id);
  if (time(p.now) - time(s!.computedAt) > p.maxAgeMs) return ev("68", "stale", "older than maxAgeMs", id);
  return ev("68", "present", "inputs, retriever versions and age all current", id);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 71: DRY_RUN_ONLY drop/backfill/continue plan. Nothing is deleted or written; unknown evidence is held, never dropped.

export type PlanAction = "would_drop_and_backfill" | "would_continue" | "would_continue_next_tier" | "exhausted" | "hold";
export interface TieredSnapshot extends RankedSnapshot { tier: string; remainingRows: number }

export function planSnapshotDropBackfill(snapshots: TieredSnapshot[], policy: SnapshotPolicy & { tiers: string[] }) {
  // tiers are caller-approved and ordered; relaxed-tier approval is the row 49 owner decision, not decided here.
  const tiers = Array.isArray(policy?.tiers) ? policy.tiers : [];
  const actions = (Array.isArray(snapshots) ? snapshots : []).map((s) => {
    const st = snapshotState(s, policy);
    const snapshotId = st.value?.snapshotId ?? null;
    if (st.state === "stale") return { snapshotId, action: "would_drop_and_backfill" as PlanAction, reason: st.reason };
    if (st.state !== "present") return { snapshotId, action: "hold" as PlanAction, reason: `${st.state}: ${st.reason}` };
    if (!(Number.isSafeInteger(s.remainingRows) && s.remainingRows >= 0)) return { snapshotId, action: "hold" as PlanAction, reason: "remainingRows missing or invalid" };
    if (s.remainingRows > 0) return { snapshotId, action: "would_continue" as PlanAction, reason: `${s.remainingRows} row(s) left in tier ${s.tier}` };
    const i = tiers.indexOf(s.tier);
    if (i < 0) return { snapshotId, action: "hold" as PlanAction, reason: `tier ${s.tier} is not in the approved tier list` };
    const nextTier = tiers[i + 1];
    return nextTier
      ? { snapshotId, action: "would_continue_next_tier" as PlanAction, reason: `tier ${s.tier} exhausted`, nextTier }
      : { snapshotId, action: "exhausted" as PlanAction, reason: `tier ${s.tier} exhausted and no further approved tier` };
  });
  return { contractVersion: CONTRACT_VERSION, row: "71", mode: "DRY_RUN_ONLY" as const, actions };
}
