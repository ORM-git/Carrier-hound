/**
 * The reader's session, read out of the cookies a browser request actually carries.
 *
 * Two feed routes need this, and they must answer the same way about the same request. /api/jobs/search learned it on
 * 20 Dec 2026, on a Pro account that was reading masked rows from that endpoint while the page in the same session
 * rendered real company names. /api/jobs/recommended learned it on 22 Dec 2026, on a comped Pro account on
 * /jobs?category=engineering where every card read "NOT SCORED YET" and company, location and salary were blurred: a
 * browser request that carried the session cookie alone was answered as a guest, and a guest has no plan and no resume,
 * so the page lost its masking and its numbers together.
 *
 * The rule both routes follow: the reader is the bearer's user OR the user of the session cookie, and the two are
 * verified by the SAME call - `supabaseAdmin.auth.getUser(token)`, the one the bearer path has always used and the one
 * known to work in production. Only the place the token came from differs. That matters: the first version of this fix
 * resolved the cookie through a second Supabase client (`@supabase/ssr` + next/headers) and it resolved nothing on the
 * live build, while a hand-made small cookie in a test passed. Reading the token here removes that second path.
 *
 * The storage key is `<project-ref>-auth-token` under the `sb-` prefix, and it is written in three shapes, all of which
 * are handled below:
 *   1. `sb-<ref>-auth-token=<value>` - the whole session in one cookie.
 *   2. `sb-<ref>-auth-token.0=<part>`, `.1=<part>`, ... - the same value split at a 3180-character boundary when the
 *      encoded session is larger than one cookie. This is the normal shape for a real browser session, and a reader
 *      that only looks for shape 1 sees no session at all.
 *   3. `<value>` is either `base64-<base64url(JSON)>` (what @supabase/ssr writes today) or a URI-encoded JSON string
 *      (older writes). Both decode to `{ access_token, refresh_token, ... }`.
 *
 * Deliberately narrow: no cookie, an unreadable value, a chunk set with a hole in it, or a token the auth server
 * rejects all answer null and leave the request a guest exactly as it was before. It never writes cookies.
 */

/**
 * True when the request carries a Supabase session cookie. The cookie is named `sb-<ref>-auth-token` and chunked as
 * `.0`, `.1` when it is large, so the match allows the chunk suffix. It says a session may be present, not that it is
 * valid - the session read decides that, and answers null when it is not.
 */
export function hasSessionCookie(req: Request): boolean {
  const cookie = req.headers.get("cookie") || "";
  return /(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(cookie);
}

/** `sb-<ref>-auth-token` or one of its chunk names, and nothing else (`-code-verifier`, `-flows-...` are not sessions). */
const SESSION_COOKIE = /^sb-[^=;]*-auth-token(?:\.(\d+))?$/;

/** Parse a Cookie header into name → value. A repeated name keeps the first, which is what a browser sends. */
function cookieMap(header: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name && !out.has(name)) out.set(name, value);
  }
  return out;
}

/**
 * The encoded session value: the single cookie when it is there, otherwise the chunks joined in numeric order.
 *
 * A chunk set is only usable when it runs from `.0` with no gaps: a hole means the browser is holding parts of two
 * different writes, and a half session must resolve no session rather than a wrong one.
 */
function sessionCookieValue(cookies: Map<string, string>): string | null {
  const chunks: { index: number; value: string }[] = [];
  let whole: string | null = null;
  for (const [name, value] of cookies) {
    const match = SESSION_COOKIE.exec(name);
    if (!match) continue;
    if (match[1] === undefined) whole = value;
    else chunks.push({ index: Number(match[1]), value });
  }
  if (whole !== null) return whole;
  if (chunks.length === 0) return null;
  chunks.sort((a, b) => a.index - b.index);
  for (let i = 0; i < chunks.length; i++) {
    if (chunks[i].index !== i) return null;
  }
  return chunks.map((c) => c.value).join("");
}

/** `base64-<base64url(JSON)>` or URI-encoded JSON, to the parsed session object, or null. */
function decodeSession(raw: string): any | null {
  let text = raw;
  if (text.startsWith("base64-")) {
    try {
      // The chunker slices at a percent-escape boundary, so the value that lands in a cookie may still be
      // URI-escaped (a trailing `%3D` for the base64 pad). Decoding it first is identity when it is not.
      let encoded = text.slice("base64-".length);
      try { encoded = decodeURIComponent(encoded); } catch { /* not escaped: use as written */ }
      const b64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
      const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
      // atob is available in the edge runtime and in node; Buffer is not guaranteed on the edge.
      const binary = typeof atob === "function" ? atob(padded) : "";
      if (!binary) return null;
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      text = new TextDecoder().decode(bytes);
    } catch {
      return null;
    }
  } else {
    try {
      text = decodeURIComponent(text);
    } catch {
      return null;
    }
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The access token the request's cookies carry, or null.
 *
 * Returned as a token rather than a user on purpose: the caller verifies it with the same `getUser(token)` call the
 * bearer path uses, so a cookie-identified request and a bearer-identified one are the same request to the auth server.
 */
export function readSessionCookieToken(req: Request): string | null {
  const header = req.headers.get("cookie") || "";
  if (!header) return null;
  const value = sessionCookieValue(cookieMap(header));
  if (!value) return null;
  const session = decodeSession(value);
  const token = session?.access_token;
  return typeof token === "string" && token.trim() ? token.trim() : null;
}

/** The signed-in user's id from a Cookie header, or null. Same helpers as the token path above. */
export function readSessionCookieUserId(cookieHeader: string): string | null {
  const value = sessionCookieValue(cookieMap(cookieHeader || ""));
  const id = value ? decodeSession(value)?.user?.id : null;
  return typeof id === "string" && id ? id : null;
}
