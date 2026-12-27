import { needsTermsAcceptance, TERMS_ACK_STORAGE_KEY, TERMS_VERSION } from "@/lib/auth/terms";

export const ACCEPT_TERMS_PATH = "/auth/accept-terms";

export const acceptTermsUrl = (next: string) => `${ACCEPT_TERMS_PATH}?returnTo=${encodeURIComponent(next)}`;

/** POST the user's own token to the accept route. True when the server recorded (or already had) the acceptance. */
export async function postTermsAcceptance(token: string): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/accept-terms", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ termsAccepted: true }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * After a successful sign-in: null when nothing is needed (returning user, or acceptance just recorded from the
 * /signup checkbox), or the accept-terms page URL when a new account has not accepted yet. Any read failure
 * returns null so a signed-in user is never locked out by a lookup error; the accept page re-checks on its own.
 */
export async function termsGateDestination(supabase: any, next: string): Promise<string | null> {
  try {
    const { data } = (await supabase?.auth?.getSession?.()) ?? {};
    const session = data?.session;
    if (!session || !needsTermsAcceptance(session.user)) return null;
    let acked = false;
    try {
      acked = typeof sessionStorage !== "undefined" && sessionStorage.getItem(TERMS_ACK_STORAGE_KEY) === TERMS_VERSION;
    } catch {}
    if (acked && session.access_token && (await postTermsAcceptance(session.access_token))) {
      try {
        sessionStorage.removeItem(TERMS_ACK_STORAGE_KEY);
      } catch {}
      return null;
    }
    return acceptTermsUrl(next);
  } catch {
    return null;
  }
}
