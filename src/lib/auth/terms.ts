/** Bumped when the Terms or Privacy Policy change in a way that needs fresh consent. */
export const TERMS_VERSION = "2026-12-06";

/**
 * Accounts created on or after this instant must have accepted the Terms (owner decision 7 Dec: the signup
 * checkbox gates Google and every other signup path, not only email). Accounts created before it are not asked.
 */
export const TERMS_REQUIRED_FROM = "2026-12-06T00:00:00Z";

/** sessionStorage key: /signup stores TERMS_VERSION here when the box was ticked before the Google redirect. */
export const TERMS_ACK_STORAGE_KEY = "cm_terms_ack";

interface TermsUserLike {
  created_at?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

/**
 * True for an account created on or after the cutover that has no recorded acceptance. A returning user
 * (older than the cutover, or already carrying terms_accepted_at) is false. A missing or unparseable
 * created_at is false: an account we cannot date is never newly blocked.
 */
export function needsTermsAcceptance(user: TermsUserLike | null | undefined): boolean {
  if (!user) return false;
  const created = Date.parse(String(user.created_at ?? ""));
  if (!Number.isFinite(created) || created < Date.parse(TERMS_REQUIRED_FROM)) return false;
  const accepted = user.user_metadata?.terms_accepted_at;
  return !(typeof accepted === "string" && accepted.length > 0);
}
