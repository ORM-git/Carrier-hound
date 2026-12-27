import { createBrowserClient } from "@supabase/ssr";
import { phCapture } from "@/lib/analytics/posthog";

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

/**
 * How long a caller waits for the lock before it stops waiting and runs the work itself, when the caller passes no
 * bound of its own. A caller with no bound is a caller that can wait for ever behind a refresh that never finishes:
 * measured 18 Dec against a spec-faithful fake, one hung refresh left every later auth call not failed and not timed
 * out but simply never run.
 */
export const LOCK_ACQUIRE_FALLBACK_MS = 5000;

const crossTabRefreshLock = async <T>(
  name: string,
  acquireTimeoutMs: number | undefined,
  fn: () => Promise<T>
): Promise<T> => {
  const hasLocks = typeof navigator !== "undefined" && "locks" in navigator && navigator.locks;
  if (!hasLocks) return fn();

  const bound = acquireTimeoutMs && acquireTimeoutMs > 0 ? acquireTimeoutMs : LOCK_ACQUIRE_FALLBACK_MS;
  // The request is abortable so that "stop waiting" can mean stop. Without this the queued request stays in the
  // queue, is granted when the holder finishes, and runs fn a second time - and with a rotating refresh token the
  // second run is the one that spends the token and destroys the session, which is the failure the lock exists to
  // prevent. Measured 18 Dec against a spec-faithful fake: a refresh slower than the acquire timeout ran twice.
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const request = () =>
    (controller
      ? navigator.locks.request(name, { signal: controller.signal }, () => fn())
      : navigator.locks.request(name, () => fn())) as Promise<T>;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), bound);
  });
  try {
    const requestPromise = request().then((value) => ({ value }));
    // When the timeout wins, the lock request would otherwise run fn() a second time; its rejection must not surface
    // as an unhandled promise rejection in the bundle either. Swallow it here, where the decision to stop waiting was
    // made.
    requestPromise.catch(() => {});
    const outcome = await Promise.race([requestPromise, timedOut]);
    if (outcome !== "timeout") return outcome.value;
    // Timed out: abort the queued request before running the work unlocked, so one refresh is one execution.
    controller?.abort();
    phCapture("supabase_lock_timeout", { lock: name });
    // If the lock was granted in the same tick as the timeout, fn still runs a second time. That is the double
    // refresh, and the next report should show it rather than hide it.
    requestPromise.then(
      () => phCapture("supabase_lock_ran_after_timeout", { lock: name }),
      () => {}
    );
    return fn();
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
