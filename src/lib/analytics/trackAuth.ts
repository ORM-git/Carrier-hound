// Reads the signed-in Supabase session from storage so /api/track can attribute a page view to the user.
// The server ignores a body userId and derives the user from an Authorization Bearer token, so the client must send the
// access token. sendBeacon cannot set headers, so callers use fetch(keepalive) when a token exists.
export interface TrackSession { userId: string; accessToken: string | null }
interface StorageLike { length: number; key(i: number): string | null; getItem(k: string): string | null }

export function readTrackSession(storage: StorageLike, nowMs: number = Date.now()): TrackSession | null {
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || !key.startsWith("sb-") || !key.includes("-auth-token")) continue;
    try {
      const parsed = JSON.parse(storage.getItem(key) || "{}");
      if (!parsed?.user?.id) continue;
      const token = typeof parsed.access_token === "string" && parsed.access_token ? parsed.access_token : null;
      // expires_at is epoch seconds; an expired token would only fail verification server-side.
      const expired = typeof parsed.expires_at === "number" && parsed.expires_at * 1000 <= nowMs;
      return { userId: parsed.user.id, accessToken: token && !expired ? token : null };
    } catch { /* ignore malformed entry */ }
  }
  return null;
}
