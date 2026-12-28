/**
 * Whether an onboarding resume upload is admitted, given the counters the route has already asked for.
 *
 * Row #3680 (owner, 26 Dec 2026): a fresh account's FIRST upload was refused with "Too many uploads. Please try again
 * later." The route bounds uploads per account (10/hour) and per IP (30/hour), both fail-closed, so the only counter a
 * first upload can trip is the IP's - and on a shared egress address (office, campus, carrier NAT, a browser fleet) 30
 * uploads in an hour is ordinary traffic, not abuse. The reader is told their upload failed and nothing points at the
 * network they are on.
 *
 * The shape here: an account's own ceiling still applies as it did, and the IP ceiling still applies to every upload
 * from an account that has already uploaded in the window. What changes is that the IP ceiling can no longer refuse an
 * account's first upload in the window - that upload is answered by a separate, larger per-IP budget instead, so
 * farming accounts from one address is still bounded, just at a number a building can actually fit under.
 *
 * `currentCount` is the store's count AFTER this request was counted (public.check_rate_limit increments, then
 * compares), so a first upload in the window is 1.
 */
/**
 * `source` is the limiter's own verdict about the STORE, not about the reader: "unavailable" means nobody answered.
 * An outage is not a ceiling, so it must not reach the reader as "Too many uploads" (28 Dec 2026).
 */
export type UploadCounter = { allowed: boolean; retryAfter: number; currentCount: number; source?: string };

export type UploadAdmission = {
  allowed: boolean;
  retryAfter: number;
  reason: "ok" | "user" | "ip" | "ip-first-uploads" | "store";
};

export function decideUploadAdmission(input: {
  /** This account's own counter. */
  user: UploadCounter;
  /** This IP's counter. */
  ip: UploadCounter;
  /** The IP's first-upload budget, asked for only when the IP ceiling refused a first upload. */
  firstUploads?: UploadCounter | null;
}): UploadAdmission {
  // A store that could not answer is not this account's ceiling (28 Dec 2026). Checked before the ceiling branch,
  // because an unavailable counter arrives as `allowed: false` and used to be read as "they upload too much".
  if (input.user.source === "unavailable" || input.ip.source === "unavailable") {
    return { allowed: false, retryAfter: 30, reason: "store" };
  }
  if (!input.user.allowed) {
    // The reader's own ceiling: they have uploaded ten times this hour, and no network question changes that.
    return { allowed: false, retryAfter: Math.max(input.user.retryAfter, 1), reason: "user" };
  }
  if (input.ip.allowed) return { allowed: true, retryAfter: 0, reason: "ok" };

  const firstUpload = input.user.currentCount <= 1;
  if (!firstUpload) {
    return { allowed: false, retryAfter: Math.max(input.ip.retryAfter, 1), reason: "ip" };
  }
  if (input.firstUploads && !input.firstUploads.allowed) {
    return { allowed: false, retryAfter: Math.max(input.firstUploads.retryAfter, 1), reason: "ip-first-uploads" };
  }
  return { allowed: true, retryAfter: 0, reason: "ok" };
}
