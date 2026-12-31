// Reads the signed-in Supabase session from storage so /api/track can attribute a page view to the user.
// The server ignores a body userId and derives the user from an Authorization Bearer token, so the client must send the
// access token. sendBeacon cannot set headers, so callers use fetch(keepalive) when a token exists.
export interface TrackSession { userId: string; accessToken: string | null; lastSignInAt?: string | null; provider?: string | null }
interface StorageLike { length: number; key(i: number): string | null; getItem(k: string): string | null }

function readFullSession(storage: StorageLike, nowMs: number): TrackSession | null {
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || !key.startsWith("sb-") || !key.includes("-auth-token")) continue;
    try {
      const parsed = JSON.parse(storage.getItem(key) || "{}");
      if (!parsed?.user?.id) continue;
      const token = typeof parsed.access_token === "string" && parsed.access_token ? parsed.access_token : null;
      // expires_at is epoch seconds; an expired token would only fail verification server-side.
      const expired = typeof parsed.expires_at === "number" && parsed.expires_at * 1000 <= nowMs;
      return {
        userId: parsed.user.id,
        accessToken: token && !expired ? token : null,
        lastSignInAt: typeof parsed.user.last_sign_in_at === "string" ? parsed.user.last_sign_in_at : null,
        provider: parsed.user.app_metadata?.provider ?? null,
      };
    } catch { /* ignore malformed entry */ }
  }
  return null;
}

export function readTrackSession(storage: StorageLike, nowMs: number = Date.now()): TrackSession | null {
  const full = readFullSession(storage, nowMs);
  return full ? { userId: full.userId, accessToken: full.accessToken } : null;
}

function decodeCookieValue(raw: string): string | null {
  try {
    let v = decodeURIComponent(raw);
    if (v.startsWith("base64-")) {
      const b64 = v.slice(7).replace(/-/g, "+").replace(/_/g, "/");
      const bin = atob(b64);
      v = new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    }
    return v;
  } catch { return null; }
}

function readCookieAuthPayload(cookieString: string): string | null {
  try {
    let single: string | null = null;
    const chunks: Record<number, string> = {};
    for (const pair of cookieString.split(";")) {
      const c = pair.trim();
      const eq = c.indexOf("=");
      if (eq === -1) continue;
      const key = c.slice(0, eq);
      if (!/^sb-.+-auth-token(?:\.\d+)?$/.test(key)) continue;
      const m = key.match(/-auth-token\.(\d+)$/);
      if (m) chunks[parseInt(m[1], 10)] = c.slice(eq + 1);
      else single = c.slice(eq + 1);
    }
    let full = single;
    if (!full && Object.keys(chunks).length) full = Object.keys(chunks).map(Number).sort((a, b) => a - b).map((k) => chunks[k]).join("");
    if (!full) return null;
    return decodeCookieValue(full);
  } catch { return null; }
}

/** Read only the session email for a local pre-init privacy decision. It is never sent to analytics. */
export function readCookieUserEmail(cookieString: string): string | null {
  try {
    const payload = readCookieAuthPayload(cookieString);
    if (!payload) return null;
    const email = JSON.parse(payload)?.user?.email;
    return typeof email === "string" && email.trim() ? email : null;
  } catch { return null; }
}

/** Session from the Supabase auth cookie (sb-*-auth-token, combined or chunked .0/.1). The browser client keeps the session there, not in localStorage. */
export function readCookieTrackSession(cookieString: string, nowMs: number = Date.now()): TrackSession | null {
  const text = readCookieAuthPayload(cookieString);
  if (!text) return null;
  const fake: StorageLike = { length: 1, key: () => "sb-cookie-auth-token", getItem: () => text };
  return readFullSession(fake, nowMs);
}

/** The signed-in session from localStorage, else from the auth cookie. */
export function readClientSession(): TrackSession | null {
  try {
    return readFullSession(localStorage, Date.now()) ?? (typeof document !== "undefined" ? readCookieTrackSession(document.cookie) : null);
  } catch { return null; }
}
