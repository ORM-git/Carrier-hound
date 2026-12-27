/**
 * Score display-consistency evidence (checklist rows 43 and 12). Pure and UNWIRED: nothing imports it; it renders,
 * caches, fetches and rescores nothing. It adds what #934 (snapshotRevisionEvidence / qualityClaimEvidence) does not:
 * the #759 reference-instant check, the named diverging field, and the explicit #812 feed_stale_kept state.
 * #812 semantics are not re-modelled: the real reconcileFeedWithDetail runs over the fixtures.
 * Every result is consistency_only: it never shows calibrated quality or live behaviour.
 * See docs/proposed/score_consistency_schema.md.
 */
import { reconcileFeedWithDetail } from "@/lib/matcher/scoreCache";

export const CONTRACT_VERSION = "score-consistency-v1";

// shortcut: same shape as EvidenceState/SourceRef in #938 dataEvidence.ts; import from there once #938 merges.
export type EvidenceState = "present" | "unknown" | "conflicting" | "stale" | "blocked";
export interface SourceRef { source: string; sourceRowId: string; observedAt: string; mappingVersion: string }

/** One surface's score as served, e.g. the feed card or the detail response for the same job. */
export interface SurfaceScore {
  surface: string;
  jobId: string;
  score: number | null;
  /** scoreInputRevision() as served. */
  scoreRevision: string | null;
  /** #759: the response's single reference instant the score and revision were computed at. */
  referenceInstant: string | null;
  ref: SourceRef;
}

/** Row 12 boundary, attached to every result. The row 61 owner decision lives in #974, so it is linked, not copied. */
export const CONSISTENCY_BOUNDARY = {
  label: "consistency_only",
  reason: "display consistency only: not evidence of score accuracy or calibrated recommendation quality (row 12); calibration is the row 61 owner decision in docs/proposed/retrieval_evidence_schema.md (#974)",
} as const;

export type ConsistencyPhase = "consistent" | "diverged" | "feed_stale_kept" | "incomplete";
export interface ConsistencyResult {
  contractVersion: string;
  row: "43";
  state: EvidenceState;
  phase: ConsistencyPhase;
  reason: string;
  boundary: typeof CONSISTENCY_BOUNDARY;
  divergedFields: Array<"score" | "scoreRevision" | "referenceInstant">;
  evidence: SurfaceScore[];
  reconciled?: { feedScoreKept: number | null; reconciledScore: number | null; scoreRevision: string };
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);
const refOk = (r: SourceRef | undefined) => !!r && str(r.source) && str(r.sourceRowId) && Number.isFinite(time(r.observedAt)) && str(r.mappingVersion);
const complete = (s: SurfaceScore | null | undefined) =>
  !!s && str(s.surface) && str(s.jobId) && typeof s.score === "number" && Number.isFinite(s.score) && str(s.scoreRevision) && Number.isFinite(time(s.referenceInstant)) && refOk(s.ref);

const result = (state: EvidenceState, phase: ConsistencyPhase, reason: string, evidence: SurfaceScore[], extra: Partial<ConsistencyResult> = {}): ConsistencyResult =>
  ({ contractVersion: CONTRACT_VERSION, row: "43", state, phase, reason, boundary: CONSISTENCY_BOUNDARY, divergedFields: [], evidence, ...extra });

/** Row 43: card and detail for one job must show one computed score with one revision and one reference instant. */
export function surfaceConsistency(card: SurfaceScore, detail: SurfaceScore): ConsistencyResult {
  const evidence = [card, detail];
  const gaps = evidence.filter((s) => !complete(s)).map((s) => s?.surface ?? "surface");
  if (gaps.length) return result("unknown", "incomplete", `${gaps.join(", ")} lacks score, scoreRevision, referenceInstant or a complete source ref`, evidence);
  if (card.jobId !== detail.jobId) return result("unknown", "incomplete", "records are for different jobs", evidence);
  const divergedFields = ([
    card.score !== detail.score && "score",
    card.scoreRevision !== detail.scoreRevision && "scoreRevision",
    time(card.referenceInstant) !== time(detail.referenceInstant) && "referenceInstant",
  ].filter(Boolean)) as ConsistencyResult["divergedFields"];
  if (divergedFields.length)
    return result("conflicting", "diverged", `${card.surface} and ${detail.surface} differ on ${divergedFields.join(", ")}`, evidence, { divergedFields });
  return result("present", "consistent", "one score, one revision, one reference instant", evidence);
}

/**
 * Row 43 changed-revision path (#812). A detail with a newer revision reconciles the client feed row to the fresh
 * detail score; the served feed keeps its old score until another fetch. That state is feed_stale_kept, never
 * consistent and never a bug. Same revision falls through to surfaceConsistency.
 */
export function reconciliationPath(feed: SurfaceScore, detail: SurfaceScore): ConsistencyResult {
  const base = surfaceConsistency(feed, detail);
  if (base.phase !== "diverged" || !base.divergedFields.includes("scoreRevision")) return base;
  // A changed revision is only a reconcilable refresh when the detail was computed later than the feed.
  if (time(detail.referenceInstant) <= time(feed.referenceInstant))
    return result("conflicting", "diverged", "revisions differ but the detail is not newer than the feed; #812 would still replace the feed row", base.evidence, { divergedFields: base.divergedFields });
  const [row] = reconcileFeedWithDetail(
    [{ id: feed.jobId, scoreRevision: feed.scoreRevision, matchScore: feed.score }],
    { id: detail.jobId, scoreRevision: detail.scoreRevision, matchScore: detail.score },
  );
  return result("stale", "feed_stale_kept", `served ${feed.surface} keeps ${feed.score} at the old revision until another fetch; reconciled view shows ${row.matchScore}`, base.evidence,
    { divergedFields: base.divergedFields, reconciled: { feedScoreKept: feed.score, reconciledScore: row.matchScore ?? null, scoreRevision: row.scoreRevision! } });
}

/** Rows 43 and 12: what fixtures prove here, and what remains gated. Never marks either row closed. */
export const SCORE_CONSISTENCY_MATRIX = [
  {
    row: "43",
    closeout: "Partial",
    provenOffline: ["card/detail same score, revision and reference instant over fixtures", "named divergence field", "#812 reconciliation to the fresh detail score with feed_stale_kept"],
    liveGate: "owner-authorized live trigger: a real job whose score inputs change between feed load and detail open, captured on production responses",
    judgedDataGate: null,
    ownerGates: ["live verification authorization"],
  },
  {
    row: "12",
    closeout: "Blocked",
    provenOffline: ["every consistency result is labelled consistency_only with a no-calibration reason"],
    liveGate: null,
    judgedDataGate: "owner-judged label set for calibration (row 61 owner decision, #974)",
    ownerGates: ["row 61 judged data and calibration method"],
  },
] as const;
