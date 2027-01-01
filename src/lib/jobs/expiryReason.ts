/**
 * The vocabulary a row's `expiry_reason` is written in (27 Dec 2026).
 *
 * `jobs.expiry_reason` holds the BUCKET a row's death falls into, not the sentence that decided it: the sentence
 * carries the row's own dates and read verdict, so keying writes by it would make every row its own update. The
 * sentence stays in the log, where a reader can find it.
 *
 * One vocabulary, four writers: cleanup's expiry pass, the ingest's own board sweep, the python lane, and the dead-link
 * pass (1 Jan 2027). All of them write the bucket directly. The python lane used to prefix its own verdict (`python_expire:<verdict>`) and its writer
 * probed only for the column's existence; since 29 Dec 2026 it writes `unseen` - its expiry is the unseen rule, a
 * proven-complete read that did not list the row - and carries the verdict in the run's expiry report instead. The
 * probe gap is recorded there too: existence is not acceptance, and a staged CHECK constraint closes this vocabulary.
 * This module is the single definition so the three cannot drift into three dialects of the same column - which is the
 * whole point of an audit column.
 */
export type ExpiryReasonBucket = "unseen" | "max-age" | "expires_at" | "dead-link";

/** Every bucket a reader should expect, in the order a run reports them. */
export const EXPIRY_REASON_BUCKETS: readonly ExpiryReasonBucket[] = ["unseen", "max-age", "expires_at", "dead-link"];

/**
 * The bucket a cleanup decision's sentence falls into.
 *
 * `unseen` is the rule that reads absence from a complete board read, `max-age` is the posted_at ceiling, and
 * `expires_at` is everything else - the explicit stamp, and any reason this function does not recognise, because a
 * reason nobody can place is still a row that went and it must not be counted as policy.
 */
export function expiryReasonBucket(reason: string): ExpiryReasonBucket {
  if (reason.startsWith("last_seen_at")) return "unseen";
  if (reason.startsWith("posted_at")) return "max-age";
  return "expires_at";
}

/**
 * The bucket the ingest's own board sweep writes.
 *
 * A row leaves through that sweep because a complete read of its board did not list it, which is the unseen rule by
 * definition - not the posted_at ceiling and not the expires_at stamp. It is a constant rather than a call because
 * the sweep knows which rule it applied; there is no sentence to classify.
 */
export const INGEST_SWEEP_BUCKET: ExpiryReasonBucket = "unseen";

/**
 * The bucket the dead-link pass writes: the page itself answered 404 or 410 (row 173, 1 Jan 2027).
 *
 * It is the one reason the ingest acts on. An employer's list page can go on linking a job whose own page is gone, and
 * being listed is what reopens a closed row, so without this the next ingest undid the pass. The ingest leaves a row
 * with this reason closed while its link is unchanged, and the pass clears the reason when the page answers again.
 *
 * Production's jobs_expiry_reason_check must be widened to allow this value before any code writes it. On 1 Jan 2027 it
 * allowed only NULL, unseen, max-age and expires_at.
 */
export const DEAD_LINK_BUCKET: ExpiryReasonBucket = "dead-link";
