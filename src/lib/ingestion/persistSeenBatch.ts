/**
 * Row 35 recurring "seen" writer (offline, unwired): one seen event per job per COMPLETE fetch, in bounded
 * batches through record_job_seen_batch (owner SQL 20261201h, held). Two truths are kept apart:
 *  - fetch completeness belongs to the evidence row and is passed in; this module never alters it.
 *  - seen-set completeness is computed here: the seen set is complete only when every job id of the fetch was
 *    attributed and written (or already present). Anything skipped, failed, rejected or unattributed is
 *    counted explicitly and makes seenSetComplete false.
 * Nothing here throws. Retries are allowed only because the DB side is idempotent on (job_id, fetch_id).
 */
export const SEEN_BATCH_MAX = 500;

export interface SeenRpcClient {
  rpc: (name: string, args: { p: { fetchId: string; at: string; jobIds: string[] } }) => PromiseLike<{ data?: unknown; error?: unknown }>;
}

export interface SeenAccounting {
  fetchComplete: boolean;
  fetchId: string | null;
  /** Job ids handed in (before dedupe). */
  requested: number;
  inputDuplicates: number;
  /** Fetched jobs that have no job id (not written, e.g. dedupe-skipped or invalid). */
  unattributed: number;
  /** Not attempted because the cap was reached. */
  skippedCap: number;
  /** Not attempted because evidence was missing or incomplete. */
  skippedNoEvidence: number;
  inserted: number;
  duplicate: number;
  rejected: number;
  /** Ids in batches whose RPC failed (after any retries). */
  failed: number;
  seenSetComplete: boolean;
}

export interface SeenInput {
  fetchId: string | null;
  fetchComplete: boolean;
  at: string;
  jobIds: readonly string[];
  unattributed: number;
  /** Max ids to attempt this run. Required: no default volume is activated by this module. */
  cap: number;
  batchSize?: number;
  /** Extra attempts for a failed batch; safe because the RPC is idempotent. Default 0. */
  maxRetries?: number;
}

export function accountingInvariantHolds(a: SeenAccounting): boolean {
  const unique = a.requested - a.inputDuplicates;
  return unique === a.skippedCap + a.skippedNoEvidence + a.inserted + a.duplicate + a.rejected + a.failed;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : NaN;
}

export async function persistSeenBatches(client: SeenRpcClient, input: SeenInput): Promise<SeenAccounting> {
  const unique = Array.from(new Set(input.jobIds));
  const acc: SeenAccounting = {
    fetchComplete: input.fetchComplete, fetchId: input.fetchId, requested: input.jobIds.length,
    inputDuplicates: input.jobIds.length - unique.length, unattributed: Math.max(0, input.unattributed),
    skippedCap: 0, skippedNoEvidence: 0, inserted: 0, duplicate: 0, rejected: 0, failed: 0, seenSetComplete: false,
  };
  const batchSize = Math.min(SEEN_BATCH_MAX, Math.max(1, Math.floor(input.batchSize ?? SEEN_BATCH_MAX)));
  const retries = Math.max(0, Math.floor(input.maxRetries ?? 0));

  if (!input.fetchComplete || !input.fetchId) {
    acc.skippedNoEvidence = unique.length;
    return acc;
  }
  const cap = Number.isFinite(input.cap) ? Math.max(0, Math.floor(input.cap)) : 0;
  const attempt = unique.slice(0, cap);
  acc.skippedCap = unique.length - attempt.length;

  for (let i = 0; i < attempt.length; i += batchSize) {
    const ids = attempt.slice(i, i + batchSize);
    let done = false;
    for (let t = 0; t <= retries && !done; t++) {
      try {
        const { data, error } = await client.rpc("record_job_seen_batch", { p: { fetchId: input.fetchId, at: input.at, jobIds: ids } });
        const d = data as Record<string, unknown> | null | undefined;
        const ins = num(d?.inserted), dup = num(d?.duplicate), rej = num(d?.rejected), inDup = num(d?.input_duplicates);
        // Trust the RPC only if its counts reconcile with what we sent; otherwise treat the batch as failed.
        if (!error && d && [ins, dup, rej, inDup].every(Number.isFinite) && inDup === 0 && ins + dup + rej === ids.length) {
          acc.inserted += ins; acc.duplicate += dup; acc.rejected += rej;
          done = true;
        }
      } catch {
        /* counted as failed below */
      }
    }
    if (!done) acc.failed += ids.length;
  }
  acc.seenSetComplete =
    acc.fetchComplete && acc.skippedCap === 0 && acc.skippedNoEvidence === 0 && acc.rejected === 0 && acc.failed === 0 && acc.unattributed === 0;
  return acc;
}

export interface SeenSummaryClient {
  rpc: (name: string, args: { p: Record<string, unknown> }) => PromiseLike<{ data?: unknown; error?: unknown }>;
}
/**
 * Persist the seen-set accounting once per fetch via record_job_seen_set_summary (owner SQL 20261201h, held).
 * The DB recomputes seen_set_complete itself; the returned value is the DB's verdict, never ours. Never throws.
 */
export async function persistSeenSummary(client: SeenSummaryClient, a: SeenAccounting): Promise<{ ok: true; seenSetComplete: boolean } | { ok: false }> {
  if (!a.fetchId) return { ok: false };
  try {
    const { data, error } = await client.rpc("record_job_seen_set_summary", {
      p: { fetchId: a.fetchId, requested: a.requested - a.inputDuplicates, unattributed: a.unattributed, skippedCap: a.skippedCap,
        skippedNoEvidence: a.skippedNoEvidence, inserted: a.inserted, duplicate: a.duplicate, rejected: a.rejected, failed: a.failed },
    });
    if (error || typeof data !== "boolean") return { ok: false };
    return { ok: true, seenSetComplete: data };
  } catch {
    return { ok: false };
  }
}
