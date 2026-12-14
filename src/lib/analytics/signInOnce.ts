/**
 * Once-per-sign-in guard for sign-in analytics. supabase-js re-fires SIGNED_IN on tab refocus and
 * session recovery, so each sink (PostHog, funnel) records a sign-in only when this browser has not
 * already recorded that exact one, keyed on user id + last_sign_in_at (same idea as
 * userEvents.maybeTrackLogin). A signup is a genuinely new account on its first sign-in, and is
 * recorded at most once per user per sink.
 */

// Supabase hands these back as null, not undefined, whenever it has no value for them - an OAuth signup can arrive
// with last_sign_in_at null. The type says so; ms() already treats anything that is not a date string as "no value".
type SignInUser = {
  id?: string | null;
  created_at?: string | null;
  last_sign_in_at?: string | null;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
};

export type SignInKind = "signup" | "login";

/** First sign-in after the account was created or confirmed: within this gap counts as the same moment. */
const SAME_MOMENT_MS = 60 * 1000;
/** An account this fresh is signing up now, whatever the provider reported for last_sign_in_at. */
const SIGNUP_WINDOW_MS = 2 * 60 * 1000;

const memorySeen = new Set<string>();

function ms(v: unknown): number {
  return typeof v === "string" ? Date.parse(v) : NaN;
}

/**
 * True when this sign-in is the account's first: last_sign_in_at equals created_at (or the email confirmation
 * time, for confirm-by-link signups) within a minute, or the account itself was created within the last two
 * minutes. The second rule is what makes a Google signup count: its user object can carry no last_sign_in_at at
 * all, and created_at is then the only reliable "this account is new" signal, so such a signup used to be
 * recorded as a login and never as a signup. Later logins move last_sign_in_at on and leave created_at behind.
 */
export function isFirstSignIn(user: SignInUser, now: number = Date.now()): boolean {
  const created = ms(user.created_at);
  if (Number.isFinite(created) && Math.abs(now - created) <= SIGNUP_WINDOW_MS) return true;
  const at = ms(user.last_sign_in_at);
  if (!Number.isFinite(at)) return false;
  return [user.created_at, user.email_confirmed_at, user.confirmed_at].some((t) => {
    const x = ms(t);
    return Number.isFinite(x) && Math.abs(at - x) <= SAME_MOMENT_MS;
  });
}

function read(key: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // storage blocked: the in-memory set below still dedupes within this page load
  }
}

/**
 * Returns what to record for this sign-in on `sink`, or null when it was already recorded (or the user
 * is unknown). Calling it claims the sign-in, so call it only when the event will really be sent.
 */
export function claimSignIn(sink: string, user: SignInUser | null | undefined): SignInKind | null {
  const id = user?.id;
  if (!id) return null;
  const signInKey = `cm_signin_seen:${sink}`;
  const signInVal = `${id}|${user?.last_sign_in_at ?? ""}`;
  if (memorySeen.has(`${signInKey}:${signInVal}`) || read(signInKey) === signInVal) return null;
  memorySeen.add(`${signInKey}:${signInVal}`);
  write(signInKey, signInVal);

  if (isFirstSignIn(user)) {
    const signupKey = `cm_signup_sent:${sink}:${id}`;
    if (!(memorySeen.has(signupKey) || read(signupKey) === "1")) {
      memorySeen.add(signupKey);
      write(signupKey, "1");
      return "signup";
    }
    // Already recorded: the same young account signing in again is a login, not a second signup.
  }
  return "login";
}

/**
 * Signup-only claim for a page load that arrives already holding a session. The OAuth callback exchanges the
 * code and hands off to /onboarding inside a second, while PostHog only initializes after load + idle, so the
 * SIGNED_IN moment can pass before anything can be sent. The first page load that can actually track asks this
 * instead. It never returns "login": a session that is already old belongs to claimSignIn.
 */
export function claimNewSignup(
  sink: string,
  user: SignInUser | null | undefined,
  now: number = Date.now()
): SignInKind | null {
  const id = user?.id;
  if (!id) return null;
  if (!isFirstSignIn(user, now)) return null;
  const signupKey = `cm_signup_sent:${sink}:${id}`;
  if (memorySeen.has(signupKey) || read(signupKey) === "1") return null;
  memorySeen.add(signupKey);
  write(signupKey, "1");
  return "signup";
}

export function __resetSignInOnceForTests(): void {
  memorySeen.clear();
}
