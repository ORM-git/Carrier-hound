/**
 * What would break the feed's remote arm (owner, 16 Dec).
 *
 * The saved-countries superset is read as two ordered arms, and the remote arm is now the single equality
 * `remote = true` (see SAVED_COUNTRY_REMOTE_ARM_CLAUSE in lib/countries). That equality matches the same rows the
 * historical three-term OR matched on today's data, and only because of a property of the data rather than of the
 * schema: no active row is scoped or eligible worldwide while its remote flag is not true. If a writer ever
 * produces such a row, the equality drops it from the pool silently, and nobody would see a missing job.
 *
 * So the property is asserted, in the daily reconciliation suite (jobs_remote_arm_equivalence), and the values
 * below are the whole of what would break it. Widen the arm deliberately when this goes red; do not widen it on a
 * hunch.
 *
 * `remote_scope = 'remote'` is deliberately not part of this: it and `remote = true` are the same 87,478 active
 * rows, so one of them is derived from the other and neither is independent evidence for the other.
 */
export const REMOTE_ARM_VIOLATION_SCOPE_VALUES = ["worldwide", "any"] as const;

export const REMOTE_ARM_VIOLATION_DESCRIPTION =
  "No active job may be remote_scope 'worldwide' or 'any', or remote_eligibility 'worldwide', while remote is not " +
  "true: the feed's remote arm reads remote = true alone, so such a row would leave the pool silently";

export interface RemoteArmRow {
  id?: string | null;
  remote?: boolean | null;
  remote_scope?: string | null;
  remote_eligibility?: string | null;
}

const normalise = (value: string | null | undefined) => (value ?? "").trim().toLowerCase();

/** True for a row the equality form would drop but the historical OR form would have served. */
export function violatesRemoteArmEquality(row: RemoteArmRow): boolean {
  const scope = normalise(row.remote_scope);
  const eligibility = normalise(row.remote_eligibility);
  const widens = (REMOTE_ARM_VIOLATION_SCOPE_VALUES as readonly string[]).includes(scope) || eligibility === "worldwide";
  return widens && row.remote !== true;
}

/** Every row in the list that would be lost by reading the arm as the equality. */
export function remoteArmViolations<T extends RemoteArmRow>(rows: readonly T[]): T[] {
  return rows.filter(violatesRemoteArmEquality);
}

/**
 * Throws when any row would be lost by the equality arm. The message carries a count, never row content: the
 * reconciliation runner prints aggregate verdicts only, and a job title in a CI log is still job data.
 */
export function assertRemoteArmEquality<T extends RemoteArmRow>(rows: readonly T[], label = "remote arm"): void {
  const violations = remoteArmViolations(rows);
  if (violations.length === 0) return;
  throw new Error(
    `${label}: ${violations.length} active row(s) would be dropped by reading the remote arm as remote = true. ` +
      `Widen the arm in lib/countries (SAVED_COUNTRY_REMOTE_ARM_CLAUSE) rather than letting the pool lose them.`
  );
}
