/**
 * A one-shot record that the reader has just finished signing up at /auth/callback.
 *
 * Owner, 16 Dec 2026 (app chat) has two rules that meet at /start. The sign-in branch offers BOTH options to a reader
 * whose signup is unfinished - "Sign up" and "View demo", each opening what it names. The funnel runs demo, then
 * signup, then payment. A reader arriving at /start from the callback has just pressed Sign up and finished it, so the
 * choice has already been answered; a reader arriving from a door (a landing CTA, the login page, a gated page) has
 * not, and must still see both options.
 *
 * Before this, /start used "this browser has ever opened the demo" as the stand-in for "already answered", which also
 * swallowed the choice for a returning reader who looked at the demo days ago - the reader the second rule is about.
 *
 * sessionStorage, not localStorage: the record belongs to this tab's trip through the callback and must not outlive it.
 * Read-and-clear on the first /start render, whatever that page then decides, so a marker can never be left behind to
 * silently skip the chooser for the next door arrival in the same tab.
 */
export const JUST_SIGNED_UP_KEY = "cm.signup.justCompleted.v1";

export function markJustSignedUp(): void {
  try {
    window.sessionStorage.setItem(JUST_SIGNED_UP_KEY, "1");
  } catch {
    // Storage unavailable (private mode, disabled): the reader simply gets the chooser, which is the safe side.
  }
}

/** Reads the marker and clears it in the same call: it is consumed by being read, not by what the page decides. */
export function consumeJustSignedUp(): boolean {
  try {
    const seen = window.sessionStorage.getItem(JUST_SIGNED_UP_KEY) === "1";
    window.sessionStorage.removeItem(JUST_SIGNED_UP_KEY);
    return seen;
  } catch {
    return false;
  }
}
