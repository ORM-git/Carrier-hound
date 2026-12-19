/**
 * The destination a sign-up is for, carried in a cookie as well as in the emailed link.
 *
 * Owner walk, 19 Dec 2026 on cac71e89: View Jobs -> sign up -> "Check your inbox" -> the emailed link ->
 * /auth/callback -> /start?next=%2Fjobs -> payment. The category screen and the demo were skipped, because the `next`
 * the sign-up carried (/demo?demo=1) was gone when the link came back.
 *
 * Our side is not where it is lost: src/app/signup/page.tsx builds /auth/callback?returnTo=<next> and
 * /api/auth/signup forwards it as emailRedirectTo after checking it points at this site. So the destination goes
 * missing in the round trip through the mailbox, and the callback's own default (/jobs) takes over. A cookie in the
 * same browser survives that round trip, which is why this exists.
 *
 * Read only when the arrival names no destination of its own, so a link that does carry one always wins. One day,
 * the life of a confirmation link; the callback clears it the moment it is used.
 */
import { getValidReturnUrl } from "./returnTo";

export const SIGNUP_DESTINATION_COOKIE = "cm_signup_next";
export const SIGNUP_DESTINATION_MAX_AGE_SECONDS = 60 * 60 * 24;

/**
 * The destination recorded in a `Cookie:` header or `document.cookie`, validated, or "" when there is none.
 *
 * getValidReturnUrl answers its fallback for anything it will not carry, so the fallback here is the empty string: a
 * value that comes back unchanged is one it accepts, and "nothing recorded" can never be confused with a destination.
 */
export function readSignupDestination(cookieHeader: string | null | undefined): string {
  const raw = cookieHeader || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== SIGNUP_DESTINATION_COOKIE) continue;
    let value = part.slice(eq + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      return "";
    }
    return getValidReturnUrl(value, "") === value ? value : "";
  }
  return "";
}

/** The destination to record for this sign-up, taken from the redirect URL it hands the mailbox. */
export function signupDestinationFromRedirect(emailRedirectTo: string | null | undefined): string {
  if (!emailRedirectTo) return "";
  try {
    const url = new URL(emailRedirectTo);
    const raw = url.searchParams.get("returnTo") || url.searchParams.get("next") || "";
    return getValidReturnUrl(raw, "") === raw ? raw : "";
  } catch {
    return "";
  }
}

/** Clear it in the browser, once the callback has read it. */
export function clearSignupDestinationCookie(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${SIGNUP_DESTINATION_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
}
