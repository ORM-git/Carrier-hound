/**
 * Is the session cookie in this browser still worth asking Supabase about?
 *
 * Live, 25 Dec 2026 05:42 IST: a browser held `sb-szakevhxhwpeskidvtfs-auth-token.0/.1` from an expired session, and
 * GET /login answered with a redirect to /jobs - no form, no message. The same cookie jar on /settings rendered
 * "Log in / Get started", so the app knew the session was dead while the sign-in page bounced the reader away from the
 * one screen that could fix it. Deleting those two cookies made the form render.
 *
 * The bounce is not the page's client redirect: /login is a public route and `src/middleware.ts` answers a session
 * holder there by asking `verifyAuthenticatedRequest`, which asks Supabase. Asking is the wrong first move for a cookie
 * whose own access token has expired: whether the answer comes back as a user depends on whether a refresh happens to
 * succeed, and a reader cannot tell "the refresh failed" from "I was never signed in". An expired cookie therefore
 * answers the form, and a live one still goes on to the redirect it always did.
 *
 * Nothing here decides that a session is VALID - only that it is stale enough that the sign-in form is the honest
 * answer. An unreadable cookie is not treated as stale, because the format is Supabase's and a shape this file does not
 * recognise must not lock a signed-in reader out of their own redirect.
 */

export interface SessionCookieFreshness {
  /** A Supabase auth cookie was in the jar at all. */
  present: boolean;
  /** Its own expiry is in the past, so the form is the honest answer rather than a redirect. */
  expired: boolean;
  /** The instant the cookie says it expires, in milliseconds since the epoch, when it could be read. */
  expiresAt: number | null;
}

const AUTH_COOKIE_NAME = /^sb-[^.]*-auth-token(?:\.(\d+))?$/;

/** Supabase SSR stores the session as `base64-<base64url JSON>`; older jars hold the JSON itself. */
function decodeSessionValue(raw: string): any | null {
  const value = String(raw || "");
  if (!value) return null;
  const payload = value.startsWith("base64-") ? value.slice("base64-".length) : value;
  const attempt = (text: string) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const direct = attempt(payload);
  if (direct) return direct;
  try {
    // base64url, in both Node and the edge runtime.
    const binary = typeof atob === "function" ? atob(payload.replace(/-/g, "+").replace(/_/g, "/")) : "";
    if (!binary) return null;
    // The bytes are UTF-8; decode them rather than trusting atob's latin1 view.
    const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
    return attempt(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

/** The expiry the session states: `expires_at` in seconds, else the access token's own `exp`. */
function statedExpiry(session: any): number | null {
  const seconds = Number(session?.expires_at);
  if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
  const token = String(session?.access_token || "");
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const binary = typeof atob === "function" ? atob(part.replace(/-/g, "+").replace(/_/g, "/")) : "";
    if (!binary) return null;
    const claims = JSON.parse(binary);
    const exp = Number(claims?.exp);
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : null;
  } catch {
    return null;
  }
}

export function readSessionCookieFreshness(
  cookies: ReadonlyArray<{ name: string; value: string }>,
  nowMs: number = Date.now(),
): SessionCookieFreshness {
  const chunks: Array<{ index: number; value: string }> = [];
  for (const cookie of cookies || []) {
    const match = AUTH_COOKIE_NAME.exec(String(cookie?.name || ""));
    if (!match) continue;
    chunks.push({ index: match[1] ? Number(match[1]) : 0, value: String(cookie.value ?? "") });
  }
  if (chunks.length === 0) return { present: false, expired: false, expiresAt: null };

  // Supabase splits a large session across `.0`, `.1`, ... in that order; a single cookie has no suffix.
  const joined = chunks
    .sort((a, b) => a.index - b.index)
    .map((chunk) => chunk.value)
    .join("");

  const session = decodeSessionValue(joined);
  const expiresAt = session ? statedExpiry(session) : null;
  if (expiresAt === null) return { present: true, expired: false, expiresAt: null };
  return { present: true, expired: expiresAt <= nowMs, expiresAt };
}
