/**
 * The user id a Supabase access token CLAIMS to be for, read without checking its signature.
 *
 * This is a guess, never an identity. Its one use is to start a reader's own reads at the same moment as the
 * `auth.getUser(token)` call that verifies the token, instead of after it. The caller must compare this value with the
 * id getUser returns and throw the early reads away when they differ or when the token does not verify. Nothing may be
 * served, logged as a user, or authorised from this value.
 *
 * Answers null for anything that is not a plain unexpired JWT with a UUID subject, and the caller then does what it
 * always did: verify first, read second.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function unverifiedSubject(token: string, nowMs: number = Date.now()): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (typeof claims?.sub !== "string" || !UUID.test(claims.sub)) return null;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return null;
    return claims.sub;
  } catch {
    return null;
  }
}
