/**
 * What a re-fetch writes to `jobs.expires_at`, and the one constant that decides it (22 Dec 2026).
 *
 * The field was written from the posting's own date by two adapters (jsonld `validThrough`, wpjobs `expiresAt`) and
 * by nobody else, so a row seen again either kept the source's date - which is in the past for a posting that is still
 * listed - or had no expiry at all. Measured on 22 Dec: 4,895 active rows already past their `expires_at`, 83% of them
 * seen in the last 48 hours, and 747,766 active rows with no `expires_at` at all.
 *
 * The rule: a sighting sets the expiry to the LATER of what the row already carries and a window from this sighting.
 * It can only ever move an expiry forward, so it cannot deactivate a row and cannot change what a reader sees.
 *
 * The window is a placeholder, deliberately not a cutoff. The staleness cutoff is the owner's decision (27 Dec, and it
 * is per source rather than one number); when he sets it, this constant is what it sets. Until then the value below
 * only has to be long enough to prove the shape, because nothing reads it as a cutoff.
 */
export const EXPIRES_AT_SEEN_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The `expires_at` a re-fetch writes: the later of the value the row already carries and `seenAt + window`.
 *
 * An unparseable or absent stored value is ignored rather than trusted; an unparseable sighting falls back to the
 * stored value unchanged, so a bad clock in one run cannot invent an expiry.
 */
export function extendedExpiresAt(
  stored: string | null | undefined,
  seenAt: string,
  windowMs: number = EXPIRES_AT_SEEN_WINDOW_MS,
): string | null {
  const sighted = Date.parse(seenAt);
  const kept = stored ? Date.parse(stored) : Number.NaN;
  if (!Number.isFinite(sighted)) return Number.isFinite(kept) ? new Date(kept).toISOString() : (stored ?? null);
  const fromSighting = sighted + windowMs;
  if (!Number.isFinite(kept)) return new Date(fromSighting).toISOString();
  return new Date(Math.max(kept, fromSighting)).toISOString();
}
