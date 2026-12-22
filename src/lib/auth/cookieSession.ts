/**
 * The reader behind the session cookie, for a route that used to know only the Authorization bearer.
 *
 * Two feed routes need this, and they must answer the same way about the same request. /api/jobs/search learned it on
 * 20 Dec 2026, on a Pro account that was reading masked rows from that endpoint while the page in the same session
 * rendered real company names. /api/jobs/recommended learned it on 22 Dec 2026, on a comped Pro account on
 * /jobs?category=engineering where every card read "NOT SCORED YET" and company, location and salary were blurred: a
 * browser request that carried the session cookie alone was answered as a guest, and a guest has no plan and no resume,
 * so the page lost its masking and its numbers together.
 *
 * The rule both routes now follow: the reader is the bearer's user OR the user of the session cookie the browser is
 * holding, and the two must never disagree about the same request. Reading the cookie can only make a route see the
 * person the page already sees - it does not widen who may see what.
 *
 * Deliberately narrow: it reads the session the browser already holds, through the same server client the rest of the
 * app uses, and every failure - no cookie, an expired or rotated one, a missing env var - answers null and leaves the
 * request a guest exactly as it was before. It never writes cookies: this is not a rotation path.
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

/** The reader behind the session cookie, or null. Never throws: a failure leaves the request a guest. */
export async function readCookieSessionUser(): Promise<{ id: string } | null> {
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return data?.user ? { id: data.user.id } : null;
  } catch {
    return null;
  }
}
