/**
 * Moderation-hidden rows must survive ingestion.
 *
 * An admin hide sets `status = 'hidden'` and `is_active = false`. Ingest writes `is_active = true` and
 * `status = 'active'` on both of its write paths (the insert/upsert payload, and the update of an existing
 * row), so without an exclusion the next run of that source resurrects a hidden job: the hide silently
 * expires within one ingest cycle. The exclusion is explicit here rather than a database trigger, so the
 * behaviour is readable in the code that depends on it.
 *
 * Two guards, because they cover different windows:
 * - the identity lookup in scripts/ingest.ts drops a hidden hit from the write batch (no wasted write), and
 * - the update carries NOT_MODERATION_HIDDEN as a filter, so a hide that lands between the lookup and the
 *   update still wins.
 */

export const HIDDEN_JOB_STATUS = "hidden";

/**
 * PostgREST filter matching every row that is not moderation-hidden. `status` is nullable on public.jobs
 * (default 'active', no NOT NULL), so `neq` alone would skip a NULL-status row; `is.null` keeps it in.
 */
export const NOT_MODERATION_HIDDEN = "status.is.null,status.neq.hidden";

export function isModerationHidden(row: { status?: string | null } | null | undefined): boolean {
  return (row?.status ?? null) === HIDDEN_JOB_STATUS;
}

/**
 * Splits a batch into the rows ingest may write and the rows moderation hid. `existing` is the identity
 * lookup result, index-aligned with `items` (undefined = no row yet, which is always writable).
 */
export function partitionModerationHidden<T>(
  items: T[],
  existing: Array<{ status?: string | null } | undefined>,
): { writable: T[]; hidden: T[] } {
  const writable: T[] = [];
  const hidden: T[] = [];
  items.forEach((item, i) => {
    if (isModerationHidden(existing[i])) hidden.push(item);
    else writable.push(item);
  });
  return { writable, hidden };
}
