/**
 * Coverage-confidence exposure contract (checklist row 59, offline half). Pure and UNWIRED: nothing imports it and it
 * imports nothing. It defines the payload a route could expose for the #785 computeRankingInputCoverage report, the
 * band rule that payload must satisfy, and who may see which field once the owner chooses to surface it. The default
 * is not surfaced. Bands describe input coverage only and are not calibrated (rows 61/62 stay owner-gated).
 * See docs/proposed/coverage_confidence_schema.md.
 */

export const CONTRACT_VERSION = "coverage-confidence-exposure-v1";
export const CLAIM = "contract_only" as const;
export const EVIDENCE_BASIS = "fixture-derived" as const;
export const LABEL = "coverage_derived_not_calibrated" as const;

// shortcut: copied from matcher/scoring.ts RANKING_INPUT_CONFIDENCE_BANDS (not imported, by contract); a test pins them equal.
export const COVERAGE_BANDS = { high: 0.8, medium: 0.45, low: 0 } as const;
export type InputConfidence = keyof typeof COVERAGE_BANDS;
export const FACTORS = ["fitScore", "locationRemoteFit", "recency", "salaryListed"] as const;
export type FactorName = (typeof FACTORS)[number];
export type FactorStatus = "used-real-data" | "used-neutral-fallback" | "used-unusable-input" | "binary-absent";

/** Structural copy of #785 RankingInputCoverageReport. */
export interface CoverageReport {
  factors: Record<FactorName, { value: number; status: FactorStatus }>;
  coverageRatio: number;
  inputConfidence: InputConfidence;
}

export interface CoverageExposurePayload {
  contractVersion: string;
  jobId: string;
  coverageRatio: number;
  inputConfidence: InputConfidence;
  /** Per-factor input status. Internal only, never surfaced. */
  factors: Record<FactorName, FactorStatus>;
  label: typeof LABEL;
  claim: typeof CLAIM;
  evidenceBasis: typeof EVIDENCE_BASIS;
}

const STATUSES: FactorStatus[] = ["used-real-data", "used-neutral-fallback", "used-unusable-input", "binary-absent"];
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** The #785 band rule: high at >= 0.8, medium at >= 0.45, else low. */
export function bandFor(coverageRatio: number): InputConfidence {
  return coverageRatio >= COVERAGE_BANDS.high ? "high" : coverageRatio >= COVERAGE_BANDS.medium ? "medium" : "low";
}

export function toExposurePayload(jobId: string, report: CoverageReport): CoverageExposurePayload {
  return {
    contractVersion: CONTRACT_VERSION,
    jobId,
    coverageRatio: report.coverageRatio,
    inputConfidence: report.inputConfidence,
    factors: Object.fromEntries(FACTORS.map((f) => [f, report.factors[f]?.status])) as Record<FactorName, FactorStatus>,
    label: LABEL,
    claim: CLAIM,
    evidenceBasis: EVIDENCE_BASIS,
  };
}

function payloadGaps(p: Partial<CoverageExposurePayload> | null | undefined): string[] {
  const r = p?.coverageRatio;
  return [
    p?.contractVersion !== CONTRACT_VERSION && "contractVersion",
    !str(p?.jobId) && "jobId",
    !(typeof r === "number" && r >= 0 && r <= 1 && Math.round(r * 10000) / 10000 === r) && "coverageRatio (0-1, 4 dp)",
    !(p?.inputConfidence && p.inputConfidence in COVERAGE_BANDS) && "inputConfidence",
    !(p?.factors && FACTORS.every((f) => STATUSES.includes(p.factors![f]))) && "factors",
    p?.label !== LABEL && `label (${LABEL} required)`,
    p?.claim !== CLAIM && "claim",
    p?.evidenceBasis !== EVIDENCE_BASIS && "evidenceBasis",
  ].filter(Boolean) as string[];
}

export function encodePayload(p: CoverageExposurePayload): string {
  const gaps = payloadGaps(p);
  if (gaps.length) throw new Error(`INVALID_PAYLOAD: ${gaps.join(", ")}`);
  return JSON.stringify(p);
}

/** Never throws. Missing label, bad shape or a band that disagrees with the ratio is never present. */
export function decodePayload(raw: string | null | undefined) {
  const out = (state: "present" | "unknown" | "conflicting", reason: string, payload?: CoverageExposurePayload) =>
    ({ contractVersion: CONTRACT_VERSION, row: "59", claim: CLAIM, evidenceBasis: EVIDENCE_BASIS, label: LABEL, state, reason, ...(payload ? { payload } : {}) });
  if (!str(raw)) return out("unknown", "no payload");
  let p: CoverageExposurePayload;
  try { p = JSON.parse(raw); } catch { return out("unknown", "payload is not JSON"); }
  const gaps = payloadGaps(p);
  if (gaps.length) return out("unknown", `payload missing or invalid: ${gaps.join(", ")}`);
  if (bandFor(p.coverageRatio) !== p.inputConfidence) return out("conflicting", `band ${p.inputConfidence} disagrees with coverageRatio ${p.coverageRatio}`, p);
  return out("present", "payload matches the #785 band rule", p);
}

// ---------------------------------------------------------------------------------------------------------------
// Surfacing rules. Follows the owner's existing score visibility: visitors masked, signed-in Free and Pro see scores.
// Default: not surfaced to anyone until the owner records a decision.

export type Audience = "visitor" | "free" | "pro";
export type SurfacingDecision = { status: "not_surfaced" } | { status: "owner_enabled"; decisionId: string };
export const DEFAULT_SURFACING: SurfacingDecision = { status: "not_surfaced" };

/** Fields any audience may ever see; the label always travels with them. Factors stay internal for everyone. */
export const SURFACEABLE_FIELDS = ["coverageRatio", "inputConfidence", "label"] as const;
export const INTERNAL_FIELDS = ["factors", "contractVersion", "claim", "evidenceBasis"] as const;
export const AUDIENCE_RULES: Record<Audience, "masked" | "may_see"> = { visitor: "masked", free: "may_see", pro: "may_see" };

export function visibleFields(p: CoverageExposurePayload, audience: Audience, surfacing: SurfacingDecision = DEFAULT_SURFACING) {
  const base = { contractVersion: CONTRACT_VERSION, row: "59", claim: CLAIM, evidenceBasis: EVIDENCE_BASIS, label: LABEL, audience };
  if (surfacing?.status !== "owner_enabled" || !str((surfacing as { decisionId?: string }).decisionId))
    return { ...base, surfaced: false as const, reason: "not surfaced: no owner surfacing decision", shown: {} };
  if (AUDIENCE_RULES[audience] !== "may_see") return { ...base, surfaced: false as const, reason: `${String(audience)} is masked, as for scores`, shown: {} };
  const shown = { coverageRatio: p.coverageRatio, inputConfidence: p.inputConfidence, label: LABEL };
  return { ...base, surfaced: true as const, reason: `owner decision ${(surfacing as { decisionId: string }).decisionId}`, shown };
}

/** Row 59 verification matrix entry. Never closed here. */
export const ROW59_MATRIX = {
  row: "59",
  closeout: "Partial",
  provenOffline: ["exposure payload round-trip with the coverage_derived_not_calibrated label", "band edges and the absent-skills case match the #785 function on fixtures",
    "default not surfaced; visitor masked, Free and Pro may see coverage fields once enabled; factors internal"],
  ownerGates: ["route or UI wiring (backend and frontend lanes)", "calibration from measured data (rows 61/62)", "live equivalence checks against served scores", "owner surfacing decision"],
  claim: CLAIM,
  evidenceBasis: EVIDENCE_BASIS,
} as const;
