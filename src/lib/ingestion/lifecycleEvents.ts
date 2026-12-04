/**
 * Row 35: explicit repost/deletion audit history. OFFLINE CONTRACT, unwired.
 * Every state change a guarded expiry or a repost causes is one immutable event row
 * (owner SQL 20261201f_job_lifecycle_events.sql, held), so "was this job deleted and why"
 * is answerable from data, not inference. Applicant counts are OUT OF SCOPE here: sources
 * that do not report them must keep them unknown (never fabricated).
 *
 * Events: seen (a complete fetch saw the job), expired (guarded-expiry-v1 fired, with the
 * evidence fetch ids), reposted (an expired key reappeared), reactivated (any other return
 * to active), deleted (owner/ops removal - never emitted by automation without the id of
 * who/what requested it).
 */
export const LIFECYCLE_EVENTS_VERSION = "lifecycle-events-v1";

export type LifecycleEventKind = "seen" | "expired" | "reposted" | "reactivated" | "deleted";

export interface LifecycleEvent {
  version: typeof LIFECYCLE_EVENTS_VERSION;
  jobId: string;
  kind: LifecycleEventKind;
  at: string; // ISO
  /** Evidence: the complete-fetch ids behind an expiry; empty for other kinds. */
  evidenceFetchIds: string[];
  /** Who/what requested a deletion; required for kind "deleted", null otherwise. */
  actor: string | null;
  note: string | null;
}

export interface BuildEventInput {
  jobId: string;
  kind: LifecycleEventKind;
  at: string;
  evidenceFetchIds?: string[];
  actor?: string | null;
  note?: string | null;
}

export function buildLifecycleEvent(input: BuildEventInput): LifecycleEvent {
  if (!input.jobId.trim()) throw new Error("jobId is required");
  const t = Date.parse(input.at);
  if (!input.at || Number.isNaN(t)) throw new Error("at must be an ISO timestamp");
  if (input.kind === "expired" && (input.evidenceFetchIds ?? []).length === 0) {
    throw new Error("an expired event must name its evidence fetch ids");
  }
  if (input.kind === "deleted" && !(input.actor ?? "").trim()) {
    throw new Error("a deleted event must name its actor; automation never deletes anonymously");
  }
  if (input.kind !== "deleted" && (input.actor ?? null) !== null && input.actor !== undefined) {
    throw new Error("actor is only set for deleted events");
  }
  return {
    version: LIFECYCLE_EVENTS_VERSION,
    jobId: input.jobId,
    kind: input.kind,
    at: input.at,
    evidenceFetchIds: [...(input.evidenceFetchIds ?? [])],
    actor: input.kind === "deleted" ? (input.actor as string) : null,
    note: input.note ?? null,
  };
}
