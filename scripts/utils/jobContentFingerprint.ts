/**
 * Change detection for the TS ingest write path.
 *
 * Why this exists: scripts/ingest.ts pushed every existing hit into updateExistingJobs, so a run
 * that re-read 14,775 unchanged rows issued 14,775 full-row updates plus a job_descriptions
 * upsert per row (run 48929928832: 15,023 fetched, 217 new, 14,775 updated). The Python pipeline
 * has compared content fingerprints since #1763 (scripts/scraper/engine.py:229 and the set-diff at
 * :403-406); this module is the same comparison for the TS path, so both writers classify a row
 * the same way.
 *
 * Direction of doubt: a column that cannot be compared - absent from the existing row, or a value
 * shape the normaliser does not recognise - counts as CHANGED. A missed comparison then costs a
 * write, never a stale row. Only a full column-by-column match is reported unchanged.
 *
 * What is deliberately NOT compared here:
 *  - insert-only columns (discovered_at, first_seen_at, created_at): they are never written on
 *    update, so a difference in them cannot mean "this row needs a write".
 *  - liveness columns (last_seen_at, expires_at, is_active, status): last_seen_at is the heartbeat and is
 *    written by the batched touch for every unchanged row; expires_at is re-stamped by the same write (a
 *    job the fetch listed is live for JOB_EXPIRY_DAYS from that fetch, see src/lib/ingest/jobExpiry.ts), so
 *    it differs on every run by design and can never mean "this row needs a content write"; is_active/status
 *    are handled by isRowLive() below, which forces a write when the row is not currently live, so the
 *    existing "a listed job is reactivated" behaviour is preserved.
 */

/** Never written by an update: insert-only, so they cannot justify one. */
export const INSERT_ONLY_JOB_COLUMNS = ["discovered_at", "first_seen_at", "created_at"] as const;

/**
 * Re-stamped by every adapter on every fetch (adapters/greenhouse.ts:179 and its siblings set
 * verified_at to the fetch time), so it differs on every run without any content changing.
 * Excluded for the same reason engine.py's fingerprint omits it; nothing under src/ reads the
 * column, and a row that does change still refreshes it.
 */
export const PER_RUN_STAMP_JOB_COLUMNS = ["verified_at"] as const;

/** The heartbeat and the liveness flags. Handled outside the content comparison. */
export const LIVENESS_JOB_COLUMNS = ["last_seen_at", "expires_at", "is_active", "status"] as const;

const INSERT_ONLY = new Set<string>(INSERT_ONLY_JOB_COLUMNS);
const LIVENESS = new Set<string>(LIVENESS_JOB_COLUMNS);
const PER_RUN_STAMP = new Set<string>(PER_RUN_STAMP_JOB_COLUMNS);

/**
 * The columns a change decision needs: everything the write payload carries except insert-only and
 * liveness columns, plus is_active/status so isRowLive() can read them from the same lookup.
 */
export function comparableJobColumns(payloadKeys: Iterable<string>): string[] {
  const cols = new Set<string>();
  for (const key of payloadKeys) {
    if (INSERT_ONLY.has(key) || LIVENESS.has(key) || PER_RUN_STAMP.has(key)) continue;
    cols.add(key);
  }
  cols.add("is_active");
  cols.add("status");
  return Array.from(cols).sort();
}

/** Postgres returns numeric as text ("120000.00"); a source sends a number (120000). Same value. */
const NUMERIC_TEXT = /^-?\d+(\.\d+)?$/;
/** An ISO-ish timestamp. Compared as an instant: the source states its offset, Postgres stores UTC. */
const ISO_LIKE = /^\d{4}-\d{2}-\d{2}([T ].*)?$/;

/**
 * One comparable form per value, so equal content compares equal across the two representations.
 * null/undefined/"" collapse together (mirrors engine.py's `str(row.get(k) or "")`), arrays compare
 * as order-insensitive sets of trimmed lowercase strings (engine.py sorts skills/top_keywords),
 * timestamps compare as instants (engine.py fingerprint_instant), numerics as numbers.
 */
export function comparableValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : String(value.getTime());
  if (Array.isArray(value)) {
    return value
      .map((v) => (v === null || v === undefined ? "" : String(v).trim().toLowerCase()))
      .filter(Boolean)
      .sort()
      .join("\u0001");
  }
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "true" : "false";
  const text = String(value).trim();
  if (text === "") return "";
  if (NUMERIC_TEXT.test(text)) return String(Number(text));
  if (ISO_LIKE.test(text)) {
    const ms = Date.parse(text);
    if (!Number.isNaN(ms)) return String(ms);
  }
  return text;
}

/**
 * Columns whose incoming value differs from the stored one. Empty means every compared column
 * already holds the value the payload would write.
 *
 * `existing` must carry the lookup's selected columns; a column missing from it is reported as
 * changed, because the caller cannot prove the row is current without it.
 */
export function diffJobFields(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>,
  columns: string[]
): string[] {
  const changed: string[] = [];
  for (const col of columns) {
    if (!(col in existing)) {
      changed.push(col);
      continue;
    }
    if (comparableValue(existing[col]) !== comparableValue(incoming[col])) changed.push(col);
  }
  return changed;
}

/**
 * Columns whose stored DEFAULT stands for "no value": currency 'USD', remote_eligibility
 * 'unknown', seniority 'unknown', salary_period 'yearly', source_type 'ats', remote/verified
 * false, education_json/experience_json '[]' (supabase/migrations).
 *
 * For these, a payload value of null or "" is UNSTATED rather than a change: the row already holds
 * the same "no value" state under the column's own default. Without this rule the comparison
 * reports a change on every run for every such row and the churn comes straight back - the shape
 * #1862 hit on the Python side, where the payload left remote_eligibility None while the stored
 * column carried 'unknown' and no fingerprint ever matched.
 */
export const DEFAULTED_JOB_COLUMNS = [
  "currency",
  "remote",
  "verified",
  "remote_eligibility",
  "seniority",
  "salary_period",
  "source_type",
  "education_json",
  "experience_json",
];

const DEFAULTED = new Set<string>(DEFAULTED_JOB_COLUMNS);

/** A null/empty payload value on a defaulted column says nothing, so it cannot be a difference. */
export function isUnstatedPayloadValue(column: string, value: unknown): boolean {
  if (!DEFAULTED.has(column)) return false;
  if (value === null || value === undefined) return true;
  return typeof value === "string" && value.trim() === "";
}

/**
 * Writers used to store remote_scope 'onsite' whenever a source stated no work model. They now send null for those
 * rows. Counting that as a change would rewrite nearly every live row on the next fetch, so on its own it is not one.
 * A row written for any other reason does take the null. Correcting the rest is a separate, batched backfill.
 */
export function isLegacyOnsiteDefault(column: string, stored: unknown, incoming: unknown): boolean {
  return column === "remote_scope" && stored === "onsite" && comparableValue(incoming) === "";
}

/**
 * A listed job is reactivated by the write (is_active: true, status: 'active'), and that must keep
 * happening: a row cleanup expired but the source still lists goes back to live on the next run,
 * exactly as it does today. So a row that is not currently live is never "unchanged", whatever its
 * content says.
 */
export function isRowLive(existing: Record<string, unknown>): boolean {
  return existing.is_active === true && existing.status === "active";
}
