/**
 * Owner decision (5 Dec 07:28): withhold job location and salary server-side from non-paid users (guests and signed-in
 * Free). Pro keeps real values. Behind one flag, OFF: with the flag off every payload is byte-identical to before.
 *
 * Masked jobs carry no real value and `comp_masked: true` (shape agreed with the frontend lane). Pro values are real and
 * carry `comp_masked: false`. Flag off: no payload changes at all.
 */
export const LOCK_LOCATION_SALARY_FLAG = "LOCK_LOCATION_SALARY_ENABLED";

export function lockLocationSalaryEnabled(value: string | undefined | null): boolean {
  return value === "true";
}

interface LockableJob {
  location?: unknown;
  salary?: unknown;
  salary_display?: unknown;
  salary_original?: unknown;
}

/**
 * Flag off: the job is returned untouched (byte-identical payload).
 * Flag on, paid (Pro): real values plus `comp_masked: false`.
 * Flag on, not paid (guest, Free): a copy with location "", salary "", salary_display null, salary_original null
 * and `comp_masked: true`. country, remote and remoteScope are not touched.
 */
export function withLockedFields<T extends LockableJob>(job: T, flagOn: boolean, paid: boolean): T & { comp_masked?: boolean } {
  if (!flagOn) return job;
  if (paid) return { ...job, comp_masked: false };
  return { ...job, location: "", salary: "", salary_display: null, salary_original: null, comp_masked: true };
}
