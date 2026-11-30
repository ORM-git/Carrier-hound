/**
 * Row 80 offline lifecycle policy. Pure and UNWIRED: nothing imports it. It returns candidate decisions and never
 * writes, expires or archives a row. Policy values are required caller configuration with no defaults.
 *
 * Elapsed time is compared in absolute milliseconds, so no timezone or day-window choice is made here.
 * Repost/duplicate semantics follow the row 39 contract (PR #915), re-expressed here, not imported.
 */

export interface LifecyclePolicy {
  /** Caller-chosen version string, echoed on every decision. */
  version: string;
  /** Consecutive complete-run misses that make an active row an expire candidate (integer >= 1). */
  expireAfterCompleteMisses: number;
  /** An inactive expired row whose last_seen_at is older than this becomes an archive candidate (ms > 0). */
  archiveRetentionMs: number;
}

/** Existing lifecycle state of one jobs row (read-only input). */
export interface LifecycleState {
  jobId: string;
  source: string;
  sourceJobId: string;
  canonicalKey: string | null;
  isActive: boolean;
  status: string;
  completeMisses: number;
  lastSeenAt: string | null;
}

export type LifecycleEvent =
  /** Listing seen unchanged in a run. */
  | { kind: "present"; source: string; sourceJobId: string; observedAt: string }
  /** Listing seen with changed fields in a run. */
  | { kind: "update"; source: string; sourceJobId: string; observedAt: string }
  /** Listing absent from a run; runComplete says whether that board's fetch was complete and full-coverage. */
  | { kind: "missing"; source: string; sourceJobId: string; observedAt: string; runComplete: boolean | null | undefined }
  /** Retention check for an existing row at a caller-supplied instant. */
  | { kind: "archive_check"; now: string };

/** A new source identity, classified against prior rows that share its canonical role. */
export interface ArrivalEvent {
  source: string;
  sourceJobId: string;
  canonicalKey: string | null;
  observedAt: string;
  /** Prior rows with the same canonical key (caller-supplied; this module does no canonical dedupe). */
  priors: LifecycleState[];
}

export type DecisionKind =
  | "reset" // present/update: complete-miss count back to 0
  | "miss_ignored_incomplete" // missing from an incomplete run: no change
  | "complete_miss" // missing from a complete run: count + 1, below N or row already inactive
  | "expire_candidate" // active row reached N complete misses
  | "archive_candidate" // inactive expired row past retention
  | "retain" // archive check: not eligible
  | "retained_arrival"
  | "cross_board_duplicate"
  | "repost_candidate"
  | "unknown" // evidence missing: no confident transition
  | "invalid"; // policy missing or invalid

export interface LifecycleDecision {
  kind: DecisionKind;
  reason: string;
  /** Proposed complete-miss count after this event; null when unchanged or unknown. */
  nextCompleteMisses: number | null;
  policyVersion: string | null;
  /** Raw inputs, preserved as given. */
  evidence: { state?: LifecycleState; event?: LifecycleEvent | ArrivalEvent; priors?: LifecycleState[] };
}

const time = (v: unknown) => (typeof v === "string" && v ? Date.parse(v) : NaN);
const known = (v: unknown) => typeof v === "string" && v.length > 0;

function policyError(p: unknown): string | null {
  const x = p as Partial<LifecyclePolicy> | null | undefined;
  if (!x || typeof x !== "object") return "policy is required (no defaults)";
  if (!known(x.version)) return "policy.version is required";
  if (!Number.isSafeInteger(x.expireAfterCompleteMisses) || (x.expireAfterCompleteMisses as number) < 1)
    return "policy.expireAfterCompleteMisses must be an integer >= 1";
  if (typeof x.archiveRetentionMs !== "number" || !Number.isFinite(x.archiveRetentionMs) || x.archiveRetentionMs <= 0)
    return "policy.archiveRetentionMs must be a finite number > 0";
  return null;
}

const decide = (
  kind: DecisionKind, reason: string, policy: unknown, evidence: LifecycleDecision["evidence"], nextCompleteMisses: number | null = null
): LifecycleDecision => ({
  kind, reason, nextCompleteMisses, evidence,
  policyVersion: known((policy as LifecyclePolicy | null)?.version) ? (policy as LifecyclePolicy).version : null,
});

const stateGap = (s: LifecycleState | null | undefined) =>
  !s ? "state is missing"
  : !known(s.source) || !known(s.sourceJobId) ? "state identity (source, source_job_id) is missing"
  : typeof s.isActive !== "boolean" || !known(s.status) ? "state is_active/status is missing"
  : !Number.isSafeInteger(s.completeMisses) || s.completeMisses < 0 ? "state completeMisses is missing or invalid"
  : null;

/** Apply one event to one existing row. Never mutates `state`. */
export function evaluateLifecycleEvent(state: LifecycleState, event: LifecycleEvent, policy: unknown): LifecycleDecision {
  const evidence = { state, event };
  const bad = policyError(policy);
  if (bad) return decide("invalid", bad, policy, evidence);
  const p = policy as LifecyclePolicy;
  const gap = stateGap(state);
  if (gap) return decide("unknown", gap, p, evidence);

  if (event?.kind === "archive_check") {
    const now = time(event.now);
    const last = time(state.lastSeenAt);
    if (!Number.isFinite(now) || !Number.isFinite(last)) return decide("unknown", "now or last_seen_at is missing or unparseable", p, evidence);
    // Same predicate as archive_expired_jobs (20261106l): inactive AND expired AND last_seen_at < cutoff.
    const eligible = !state.isActive && state.status === "expired" && last < now - p.archiveRetentionMs;
    return decide(eligible ? "archive_candidate" : "retain",
      eligible ? "inactive expired row past retention" : "not inactive+expired past retention", p, evidence);
  }

  if (!event || !["present", "update", "missing"].includes(event.kind)) return decide("unknown", "unrecognised event", p, evidence);
  if (!known(event.source) || !known(event.sourceJobId)) return decide("unknown", "event identity is missing", p, evidence);
  if (event.source !== state.source || event.sourceJobId !== state.sourceJobId)
    return decide("unknown", "event identity does not match state identity", p, evidence);
  if (!Number.isFinite(time(event.observedAt))) return decide("unknown", "observedAt is missing or unparseable", p, evidence);

  if (event.kind !== "missing") return decide("reset", `${event.kind} observation resets complete misses`, p, evidence, 0);
  if (typeof event.runComplete !== "boolean") return decide("unknown", "run completeness is unknown", p, evidence);
  if (!event.runComplete) return decide("miss_ignored_incomplete", "missing from an incomplete run: no increment", p, evidence);
  const next = state.completeMisses + 1;
  const expire = state.isActive && next >= p.expireAfterCompleteMisses;
  return decide(expire ? "expire_candidate" : "complete_miss",
    expire ? `${next} consecutive complete misses >= ${p.expireAfterCompleteMisses}` : `${next} consecutive complete misses`, p, evidence, next);
}

/** Classify a new source identity: first arrival, cross-board duplicate, or repost candidate (row 39 rule). */
export function classifyArrival(arrival: ArrivalEvent, policy: unknown): LifecycleDecision {
  const evidence = { event: arrival, priors: arrival?.priors };
  const bad = policyError(policy);
  if (bad) return decide("invalid", bad, policy, evidence);
  if (!arrival || !known(arrival.source) || !known(arrival.sourceJobId)) return decide("unknown", "arrival identity is missing", policy, evidence);
  if (!Number.isFinite(time(arrival.observedAt))) return decide("unknown", "observedAt is missing or unparseable", policy, evidence);
  // Unlike the row 39 count, a lifecycle decision needs a canonical rule: without it repost status is unknowable.
  if (!known(arrival.canonicalKey)) return decide("unknown", "no canonical key: repost/duplicate status cannot be determined", policy, evidence);
  if (!Array.isArray(arrival.priors)) return decide("unknown", "prior-role evidence is missing", policy, evidence);
  const priors = arrival.priors.filter((r) => r?.canonicalKey === arrival.canonicalKey);
  if (priors.some((r) => stateGap(r))) return decide("unknown", "a prior row lacks identity or state evidence", policy, evidence);
  if (priors.some((r) => r.source === arrival.source && r.sourceJobId === arrival.sourceJobId))
    return decide("unknown", "arrival identity already exists: this is an update, not an arrival", policy, evidence);

  const live = (r: LifecycleState) => r.isActive && r.status === "active";
  if (priors.length === 0) return decide("retained_arrival", "first row for this canonical role", policy, evidence);
  if (priors.some((r) => live(r) && r.source !== arrival.source))
    return decide("cross_board_duplicate", "role is live on another board", policy, evidence);
  return decide("repost_candidate", "role existed before (expired, or same board under a new source_job_id)", policy, evidence);
}
