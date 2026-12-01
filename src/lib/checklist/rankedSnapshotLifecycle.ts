/**
 * Ranked snapshot lifecycle contract (checklist row 68, offline half). Pure and UNWIRED: nothing imports it; it runs
 * no queue, worker, store or network call and reads no clock (the caller supplies `now`). It defines the snapshot
 * schema, build-trigger rules, three-state freshness, failure semantics and the undecided row 71 policy slot.
 * Key part names match #978's ranked-list cache key (unmerged, so not imported); filterSignature is caller-supplied.
 * Every output is contract_only and fixture-derived: no hit-rate, latency or capacity claim.
 * See docs/proposed/ranked_snapshot_schema.md.
 */

export const CONTRACT_VERSION = "ranked-snapshot-lifecycle-v1";
export const CLAIM = "contract_only" as const;
export const EVIDENCE_BASIS = "fixture-derived" as const;

export interface SnapshotKeyParts {
  userId: string;
  profileVersion: string;
  /** Canonical filter signature (#978 filterSignature once merged); opaque here. */
  filterSignature: string;
  poolVersion: string;
  scoreRevision: string;
  salaryAudience: string;
}

/** Owner-settled row 71 policy (1 Dec 14:14/14:41 IST, rows 49/50); the only id the slot may carry once decided. */
export const ROW71_SETTLED_POLICY_ID = "owner-2026-12-01-row49-row50" as const;
/** Row 71 tier-continuation policy socket: undecided, or decided with exactly the owner-settled id. */
export type ContinuationPolicySlot =
  | { slot: "row71_tier_continuation"; status: "undecided"; decidedBy: null }
  | { slot: "row71_tier_continuation"; status: "decided"; decidedBy: typeof ROW71_SETTLED_POLICY_ID };
export const UNDECIDED_POLICY: ContinuationPolicySlot = { slot: "row71_tier_continuation", status: "undecided", decidedBy: null };

export interface RankedSnapshot {
  contractVersion: string;
  snapshotId: string;
  key: SnapshotKeyParts;
  /** Ranked best-first; every job carries the score and score revision it was ranked with. */
  jobs: Array<{ canonicalJobId: string; score: number; scoreRevision: string }>;
  /** Declared length; a snapshot whose jobs do not match it is partial and never served. */
  rowCount: number;
  /** Caller-supplied build instant. */
  builtAt: string;
  /** The source data window the ranking covers (e.g. the pool's posted_at range). */
  sourceWindow: { from: string; to: string };
  continuationPolicy: ContinuationPolicySlot;
}

/** Caller-supplied; no defaults. fresh for freshForSeconds, then labeled stale for servableStaleForSeconds, then expired. */
export interface FreshnessPolicy { freshForSeconds: number; servableStaleForSeconds: number }
export type Freshness = "fresh" | "stale_servable" | "expired";

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);
const KEY_FIELDS: Array<keyof SnapshotKeyParts> = ["userId", "profileVersion", "filterSignature", "poolVersion", "scoreRevision", "salaryAudience"];
const base = { contractVersion: CONTRACT_VERSION, row: "68", claim: CLAIM, evidenceBasis: EVIDENCE_BASIS } as const;

function snapshotGaps(s: Partial<RankedSnapshot> | null | undefined): string[] {
  const jobs = s?.jobs;
  return [
    !str(s?.snapshotId) && "snapshotId",
    !(s?.key && KEY_FIELDS.every((k) => str(s.key![k]))) && "key parts",
    !(Array.isArray(jobs) && jobs.every((j) => str(j?.canonicalJobId) && typeof j.score === "number" && Number.isFinite(j.score) && str(j.scoreRevision))) && "jobs",
    Array.isArray(jobs) && new Set(jobs.map((j) => j?.canonicalJobId)).size !== jobs.length && "jobs (duplicate ids)",
    !(Number.isSafeInteger(s?.rowCount) && Array.isArray(jobs) && s!.rowCount === jobs.length) && "rowCount (partial snapshot)",
    !Number.isFinite(time(s?.builtAt)) && "builtAt",
    !(Number.isFinite(time(s?.sourceWindow?.from)) && Number.isFinite(time(s?.sourceWindow?.to)) && time(s!.sourceWindow!.from) <= time(s!.sourceWindow!.to)) && "sourceWindow",
    !(s?.continuationPolicy?.slot === "row71_tier_continuation" && (
      (s.continuationPolicy.status === "undecided" && s.continuationPolicy.decidedBy === null)
      || (s.continuationPolicy.status === "decided" && s.continuationPolicy.decidedBy === ROW71_SETTLED_POLICY_ID)
    )) && `continuationPolicy (must be undecided or decided by ${ROW71_SETTLED_POLICY_ID}; rows 49/50)`,
    Array.isArray(jobs) && s?.key && jobs.some((j) => j?.scoreRevision !== s.key!.scoreRevision) && "jobs scored under a different revision than the key",
  ].filter(Boolean) as string[];
}

export function encodeSnapshot(s: RankedSnapshot): string {
  const gaps = snapshotGaps(s);
  if (gaps.length) throw new Error(`INVALID_SNAPSHOT: ${gaps.join(", ")}`);
  return JSON.stringify(s);
}

/** Never throws. Broken values are unknown, foreign versions stale; neither is ever servable. */
export function decodeSnapshot(raw: string | null | undefined) {
  const out = (state: "present" | "unknown" | "stale", reason: string, snapshot?: RankedSnapshot) => ({ ...base, state, reason, ...(snapshot ? { snapshot } : {}) });
  if (!str(raw)) return out("unknown", "no stored snapshot");
  let s: RankedSnapshot;
  try { s = JSON.parse(raw); } catch { return out("unknown", "stored snapshot is not JSON"); }
  if (s?.contractVersion !== CONTRACT_VERSION) return out("stale", `foreign contractVersion ${String(s?.contractVersion)}; never served`);
  const gaps = snapshotGaps(s);
  if (gaps.length) return out("unknown", `broken snapshot: ${gaps.join(", ")}`);
  return out("present", "valid snapshot", s);
}

/** Fixture-clock freshness. now - builtAt < fresh -> fresh; < fresh + stale window -> stale_servable; else expired. */
export function freshnessState(s: Pick<RankedSnapshot, "builtAt">, now: string, policy: FreshnessPolicy | null | undefined) {
  if (!Number.isFinite(time(now))) return { ...base, state: "blocked" as const, reason: "caller must supply now" };
  if (!policy || !(Number.isSafeInteger(policy.freshForSeconds) && policy.freshForSeconds > 0) || !(Number.isSafeInteger(policy.servableStaleForSeconds) && policy.servableStaleForSeconds >= 0))
    return { ...base, state: "blocked" as const, reason: "freshness policy needs freshForSeconds > 0 and servableStaleForSeconds >= 0" };
  const ageS = (time(now) - time(s.builtAt)) / 1000;
  if (ageS < 0) return { ...base, state: "conflicting" as const, reason: "builtAt is after now" };
  const state: Freshness = ageS < policy.freshForSeconds ? "fresh" : ageS < policy.freshForSeconds + policy.servableStaleForSeconds ? "stale_servable" : "expired";
  return { ...base, state, reason: `age ${ageS}s against fresh ${policy.freshForSeconds}s + stale ${policy.servableStaleForSeconds}s` };
}

// ---------------------------------------------------------------------------------------------------------------
// Build triggers. Declared rule: which key part each trigger changes, and whether the previous snapshot may still be
// served (labeled stale, within its clock window) until the rebuild lands.

export type BuildTrigger =
  | { type: "profile_change"; profileVersion: string }
  | { type: "ingestion_wave"; poolVersion: string }
  | { type: "score_revision_bump"; scoreRevision: string }
  | { type: "scheduled" };

export const TRIGGER_RULES = {
  profile_change: { decision: "rebuild_required", keyPart: "profileVersion", previous: "not_servable", why: "ranking was computed for a different profile" },
  ingestion_wave: { decision: "rebuild_required", keyPart: "poolVersion", previous: "servable_labeled_stale", why: "ranking is still correct for its older pool; newer jobs are missing" },
  score_revision_bump: { decision: "rebuild_required", keyPart: "scoreRevision", previous: "not_servable", why: "scores under an old revision would disagree with card/detail scores (row 43)" },
  scheduled: { decision: "owner_gated", keyPart: null, previous: "unchanged", why: "scheduled rebuilds need a queue/worker choice (owner gate)" },
} as const;

export function buildDecision(trigger: BuildTrigger) {
  const rule = TRIGGER_RULES[trigger?.type as keyof typeof TRIGGER_RULES];
  if (!rule) return { ...base, trigger: null, decision: "unknown" as const, reason: "unrecognised trigger" };
  if (rule.keyPart && !str((trigger as Record<string, unknown>)[rule.keyPart])) return { ...base, trigger: trigger.type, decision: "unknown" as const, reason: `${trigger.type} without ${rule.keyPart}` };
  return { ...base, trigger: trigger.type, ...rule };
}

// ---------------------------------------------------------------------------------------------------------------
// Serving: what a reader may do with a stored snapshot for the current key parts and clock.

export type ServeAs = "current" | "labeled_stale" | "not_served";

export function serveDecision(raw: string | null | undefined, current: SnapshotKeyParts, now: string, policy: FreshnessPolicy) {
  const out = (serveAs: ServeAs, reason: string, extra: Record<string, unknown> = {}) => ({ ...base, serveAs, reason, continuationPolicy: UNDECIDED_POLICY, ...extra });
  const d = decodeSnapshot(raw);
  if (d.state !== "present") return out("not_served", `${d.state}: ${d.reason}`);
  const s = d.snapshot!;
  const changed = KEY_FIELDS.filter((k) => s.key[k] !== current?.[k]);
  // Only an older pool keeps the previous snapshot servable (labeled stale); any other key change makes it wrong.
  if (changed.some((k) => k !== "poolVersion")) return out("not_served", `key parts changed: ${changed.join(", ")}`, { snapshotId: s.snapshotId, changed });
  const f = freshnessState(s, now, policy);
  if (f.state === "blocked" || f.state === "conflicting") return out("not_served", `${f.state}: ${f.reason}`, { snapshotId: s.snapshotId });
  if (f.state === "expired") return out("not_served", `expired: ${f.reason}`, { snapshotId: s.snapshotId, freshness: f.state });
  if (f.state === "stale_servable" || changed.length) return out("labeled_stale", changed.length ? "older pool version; rebuild pending" : f.reason, { snapshotId: s.snapshotId, freshness: f.state, changed });
  return out("current", f.reason, { snapshotId: s.snapshotId, freshness: f.state });
}

// ---------------------------------------------------------------------------------------------------------------
// Failure semantics: a failed or partial build never replaces or touches the previous snapshot.

export interface StoreState { current: string | null; lastBuild: { status: "succeeded" | "failed"; at: string; reason: string } | null }
export type BuildResult = { status: "succeeded"; at: string; snapshot: RankedSnapshot } | { status: "failed"; at: string; reason: string };

export function applyBuildResult(prev: StoreState, result: BuildResult): StoreState & typeof base {
  if (result?.status === "succeeded") {
    const gaps = snapshotGaps(result.snapshot);
    if (!gaps.length && result.snapshot.contractVersion === CONTRACT_VERSION)
      return { ...base, current: JSON.stringify(result.snapshot), lastBuild: { status: "succeeded", at: result.at, reason: `snapshot ${result.snapshot.snapshotId} built` } };
    return { ...base, current: prev.current, lastBuild: { status: "failed", at: result.at, reason: `built snapshot rejected: ${gaps.join(", ") || "foreign contractVersion"}` } };
  }
  return { ...base, current: prev.current, lastBuild: { status: "failed", at: result?.at ?? "", reason: str((result as { reason?: string })?.reason) ? (result as { reason: string }).reason : "build failed without a reason" } };
}

/** Row 68 verification matrix entry. Never closed here. */
export const ROW68_MATRIX = {
  row: "68",
  closeout: "Partial",
  provenOffline: ["snapshot schema round-trip; broken = unknown, foreign version = stale, neither served", "build-trigger decisions per cause; scheduled rebuild owner-gated",
    "fresh / stale_servable / expired on a caller-supplied clock", "failed or partial builds leave the previous snapshot untouched", "row 71 policy slot named and undecided"],
  ownerGates: ["queue and worker choice", "snapshot storage choice", "route wiring (backend lane)", "activation by the owner", "live hit and latency measurement", "row 71 continuation policy (rows 49/50)"],
  claim: CLAIM,
  evidenceBasis: EVIDENCE_BASIS,
} as const;
