import { createBrowserClient } from "@supabase/ssr";

/**
 * Browser-side Supabase client.
 * Safe to import in "use client" components.
 * Uses the public anon key - never the service role key.
 * Throws when the public Supabase env vars are missing. No placeholder fallbacks.
 */
let browserClient: ReturnType<typeof createBrowserClient> | null = null;

/**
 * Cross-tab refresh lock (owner report 13 Dec, from a paying user's session).
 *
 * The browser client is created without a lock, so two tabs on the same account each hold the same refresh token and
 * both refresh it. Supabase rotates refresh tokens, so the loser's request is rejected as a spent token - and
 * @supabase/auth-js answers a non-retryable refresh failure whose access token has expired by destroying the stored
 * session (`_removeSession`, which also emits SIGNED_OUT). That wipes the shared cookie jar, so the tab that won the
 * race is logged out too, with no user action and no warning.
 *
 * A Web Lock makes the second tab wait for the first one's refresh and then read the token it wrote, which is the
 * documented way to serialise refreshes across tabs. It is the same signature GoTrueClient expects of a lock:
 * (name, acquireTimeoutMs, fn). Web Locks releases a lock when its tab unloads, so a tab that dies while
 * refreshing cannot hold this one forever and no heartbeat is needed here.
 */
const crossTabRefreshLock = async <T>(
  name: string,
  acquireTimeoutMs: number | undefined,
  fn: () => Promise<T>
): Promise<T> => {
  const hasLocks = typeof navigator !== "undefined" && "locks" in navigator && navigator.locks;
  if (!hasLocks) return fn();

  const request = () => navigator.locks.request(name, () => fn()) as Promise<T>;
  // A timeout means another tab is still holding the lock. Run the work unlocked rather than reject: a lock that
  // fails the refresh turns a rare logout into a common one, and a double refresh is the cheaper mistake. The cost is
  // that fn can run twice if the lock arrives after the timeout - acceptable for a token refresh, which is idempotent
  // apart from the rotation itself.
  if (!acquireTimeoutMs || acquireTimeoutMs <= 0) return request();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), acquireTimeoutMs);
  });
  try {
    const requestPromise = request().then((value) => ({ value }));
    // When the timeout wins, the lock request keeps running - and it runs fn(), which for a refresh that lost a
    // rotation race is exactly the call that rejects. Nobody awaits it at that point, so its rejection would surface
    // as an unhandled promise rejection in the bundle; swallow it here, where the decision to stop waiting was made.
    requestPromise.catch(() => {});
    const outcome = await Promise.race([requestPromise, timedOut]);
    return outcome === "timeout" ? fn() : outcome.value;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

export function createClient() {
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockSupabaseClient) {
    return (globalThis as any).__mockSupabaseClient;
  }
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      "Missing Supabase environment variables: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set."
    );
  }

  if (typeof window === "undefined") {
    return createBrowserClient(supabaseUrl, supabaseAnonKey);
  }

  if (!browserClient) {
    browserClient = createBrowserClient(supabaseUrl, supabaseAnonKey, {
      auth: { lock: crossTabRefreshLock },
    });
  }

  return browserClient;
}
