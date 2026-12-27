/**
 * Why a reader is on the login page (owner report 13 Dec, from a paying user's session).
 *
 * A session can end two ways and the app could not tell them apart: the reader signed out, or the session was
 * destroyed underneath them - the case in that report, where a second tab lost a refresh-token race and the auth SDK
 * wiped the shared session, so the tab that won was logged out too. Both looked like a bare login form, which is why a
 * product bug read as "the site forgot me".
 *
 * These helpers record which one happened. They deliberately do NOT claim to know the mechanism: an unexpected sign-out
 * is reported as "your session ended", never as "a token race" - the app cannot distinguish a race from a revoked
 * session, and guessing in user-facing copy would be worse than saying less.
 */

const INTENTIONAL_KEY = "careermonke_signout_intentional";
const LOST_KEY = "careermonke_session_lost";

function store(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null; // private mode or storage disabled: the marker is a nicety, never a dependency
  }
}

/** Called by the app's own sign-out paths, immediately before the session is ended. */
export function markIntentionalSignOut(): void {
  store()?.setItem(INTENTIONAL_KEY, "1");
}

/**
 * Called when the auth client reports SIGNED_OUT. Records an unexpected loss unless one of our own sign-out paths
 * announced itself first, and clears the flag either way so it cannot leak into a later sign-out.
 */
export function noteSignedOut(): void {
  const s = store();
  if (!s) return;
  const intentional = s.getItem(INTENTIONAL_KEY) === "1";
  s.removeItem(INTENTIONAL_KEY);
  if (!intentional) s.setItem(LOST_KEY, "1");
}

/** Read once on the login page: true when the last sign-out was not the reader's own, and clears the marker. */
export function consumeSessionLost(): boolean {
  const s = store();
  if (!s) return false;
  const lost = s.getItem(LOST_KEY) === "1";
  if (lost) s.removeItem(LOST_KEY);
  return lost;
}
