/**
 * Row 80: guarded expiry and repost model, on top of the row 78 fetch evidence.
 * OFFLINE CONTRACT, unwired: nothing imports this outside its test.
 *
 * Current behavior (cleanup.ts): a job expires when it is unseen for 7 days AND a whole
 * scheduled corpus cycle completed. This contract tightens that to per-board evidence:
 * a job may expire only after N CONSECUTIVE COMPLETE board fetches each provably miss it
 * (completeness decided by fetchEvidence.ts, persisted by 20261201d_job_fetch_evidence.sql).
 * An incomplete fetch proves nothing, so it breaks the streak and shields every job of
 * that board from expiry. Wiring MUST AND this with the existing 7-day safety in
 * cleanup.ts (both conditions hold before any expiry); this module does not check that itself.
 *
 * Repost model: when an expired (source, board, jobKey) reappears in a later complete
 * fetch, it is a REPOST, not a new job: it reactivates with its original first_seen_at
 * preserved and repost_count incremented (columns in 20261201e, owner-held). A key never
 * seen before is NEW; a key still active is a REFRESH.
 */
export const EXPIRY_POLICY_VERSION = "guarded-expiry-v1";
/** PROPOSED N: consecutive complete-fetch misses required before a job may expire. Owner policy. */
export const DEFAULT_COMPLETE_MISS_THRESHOLD = 3;

export interface BoardFetchRecord {
  fetchId: string;
  finishedAt: string; // ISO
  complete: boolean;
  /** Job keys (source_job_id) provably present in this fetch. Only trustworthy when complete. */
  seenJobKeys: readonly string[];
}

export type ExpiryDecision =
  | { decision: "expire"; completeMisses: number }
  | { decision: "keep"; reason: "seen_in_complete_fetch" | "insufficient_complete_streak" | "shielded_by_incomplete_fetch"; completeMisses: number };

/** The most recent fetches, newest first. */
export function sortFetchesRecentFirst(fetches: readonly BoardFetchRecord[]): BoardFetchRecord[] {
  return [...fetches].sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
}

/**
 * Count consecutive COMPLETE misses for jobKey, walking newest-first. Stops at the first
 * fetch that saw the job, and at the first INCOMPLETE fetch (which shields the job).
 */
export function consecutiveCompleteMisses(recentFirst: readonly BoardFetchRecord[], jobKey: string): {
  misses: number;
  shielded: boolean;
  seen: boolean;
} {
  let misses = 0;
  for (const f of recentFirst) {
    if (!f.complete) return { misses, shielded: true, seen: false };
    if (new Set(f.seenJobKeys).has(jobKey)) return { misses, shielded: false, seen: true };
    misses++;
  }
  return { misses, shielded: false, seen: false };
}

export function evaluateExpiry(
  fetches: readonly BoardFetchRecord[],
  jobKey: string,
  threshold: number = DEFAULT_COMPLETE_MISS_THRESHOLD,
): ExpiryDecision {
  const recentFirst = sortFetchesRecentFirst(fetches);
  const r = consecutiveCompleteMisses(recentFirst, jobKey);
  if (r.seen) return { decision: "keep", reason: "seen_in_complete_fetch", completeMisses: r.misses };
  if (r.shielded) return { decision: "keep", reason: "shielded_by_incomplete_fetch", completeMisses: r.misses };
  if (r.misses >= threshold) return { decision: "expire", completeMisses: r.misses };
  return { decision: "keep", reason: "insufficient_complete_streak", completeMisses: r.misses };
}

export type ArrivalClass = "new" | "refresh" | "repost";
export function classifyArrival(jobKey: string, activeKeys: ReadonlySet<string>, expiredKeys: ReadonlySet<string>): ArrivalClass {
  if (activeKeys.has(jobKey)) return "refresh";
  if (expiredKeys.has(jobKey)) return "repost";
  return "new";
}
