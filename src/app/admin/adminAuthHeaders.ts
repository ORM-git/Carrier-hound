import { createClient } from "@/lib/supabase/client";

/**
 * Bearer header from the live browser session. The server accepts the session cookie too, but the cookie copy of the
 * access token can be stale, and an expired cookie gives "Forbidden: Admin access only." on pages that sent no header.
 * getSession() refreshes an expired token, so the header is always current. Falls back to cookie-only on any error.
 */
export async function adminAuthHeaders(): Promise<Record<string, string>> {
  try {
    const { data: { session } } = await createClient().auth.getSession();
    if (session?.access_token) return { Authorization: `Bearer ${session.access_token}` };
  } catch {}
  return {};
}
