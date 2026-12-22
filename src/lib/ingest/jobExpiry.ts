/**
 * How long a job stays live after the last fetch that listed it.
 *
 * `jobs.expires_at` used to be written only by the expiry paths (a job dropped from a board, or cleanup),
 * which stamped it with "now" at the moment of death; nothing moved it forward when the same posting came
 * back on a later fetch. On 21 Dec 2026 that left 4,895 active rows past their own expires_at, 4,060 of
 * them seen on a board inside the last 48 hours: the column claimed a live, freshly re-fetched job had
 * expired, so no reader could enforce it.
 *
 * Every write that records "this job is live now" now stamps expires_at = fetch instant + this window, so
 * a posting that keeps being fetched keeps its date in the future, and one the source stops listing stops
 * moving and runs out on its own.
 *
 * The window is the same 7 days cleanup.ts already uses for `last_seen_at` (unseenExpiryDays default), so
 * the column agrees with the rule that judges a row today instead of inventing a second cutoff: a row goes
 * past its expires_at at the moment the unseen rule would already consider it gone. ATS rows keep the
 * open-board exemption in cleanup.ts, so a listed job is still never expired on a date alone.
 */
export const JOB_EXPIRY_DAYS = 7;

export const JOB_EXPIRY_MS = JOB_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

/** The expires_at a write stamps for a job the fetch instant `fetchInstant` saw listed. */
export function expiresAtForFetch(fetchInstant: string | Date): string {
  const ms = typeof fetchInstant === "string" ? Date.parse(fetchInstant) : fetchInstant.getTime();
  if (!Number.isFinite(ms)) throw new Error(`expiresAtForFetch: unusable fetch instant ${String(fetchInstant)}`);
  return new Date(ms + JOB_EXPIRY_MS).toISOString();
}
