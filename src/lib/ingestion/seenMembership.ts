/**
 * Row 35: derive "seen" membership strictly from the exact fetch. The DB function record_job_seen_batch only
 * checks job exists + jobs.source = evidence source, so it can accept a same-source job that was NOT in this
 * fetch. Therefore the DB does NOT enforce membership; this module does, before any RPC call.
 * A job id is included only when its resolved (source, source_job_id) equals a fetched key exactly and that
 * key resolves to exactly one id. Everything else is counted, never guessed.
 * Offline/inert: nothing calls this unless the ingest hook is explicitly enabled (default off).
 */
export interface FetchedKey { source: string; source_job_id: string }
export interface ResolvedJob { id: string; source: string; source_job_id: string }

export interface SeenMembership {
  jobIds: string[];
  /** Fetched keys with no resolved id, or more than one distinct id (ambiguous). */
  unattributed: number;
  /** Resolved rows whose key is not in this fetch (same-source strays, board twins): excluded. */
  excludedNotInFetch: number;
  /** Resolved rows from another source than the evidence source: excluded. */
  excludedForeignSource: number;
  ambiguous: number;
  fetchedUnique: number;
}

const k = (s: string, j: string) => `${s}\u0000${j}`;

export function deriveSeenMembership(evidenceSource: string, fetched: readonly FetchedKey[], resolved: readonly ResolvedJob[]): SeenMembership {
  const fetchedKeys = new Set<string>();
  for (const f of fetched) if (f.source === evidenceSource && f.source_job_id) fetchedKeys.add(k(f.source, f.source_job_id));
  const byKey = new Map<string, Set<string>>();
  let excludedNotInFetch = 0, excludedForeignSource = 0;
  for (const r of resolved) {
    if (r.source !== evidenceSource) { excludedForeignSource++; continue; }
    const key = k(r.source, r.source_job_id);
    if (!fetchedKeys.has(key)) { excludedNotInFetch++; continue; }
    (byKey.get(key) ?? byKey.set(key, new Set()).get(key)!).add(r.id);
  }
  const jobIds: string[] = [];
  let unattributed = 0, ambiguous = 0;
  fetchedKeys.forEach((key) => {
    const ids = byKey.get(key);
    if (!ids || ids.size === 0) unattributed++;
    else if (ids.size > 1) { unattributed++; ambiguous++; }
    else jobIds.push(Array.from(ids)[0]);
  });
  return { jobIds, unattributed, excludedNotInFetch, excludedForeignSource, ambiguous, fetchedUnique: fetchedKeys.size };
}
