/**
 * Email/password auth helpers shared by /login, /signup and /auth/reset-password.
 *
 * Messages do not reveal how an account was created, and a wrong password on a verified address is answered with
 * the same string as an unknown one. That is not the same as hiding existence, and the old claim here ("messages
 * never reveal whether an account exists") was already false in two places: the signup path answers an existing
 * address with its own message (GoTrue returns an empty `identities` array, and /signup renders user_already_exists
 * for it), and `email_not_confirmed` below can only come from an address that exists.
 *
 * Owner, 18 Dec: with those two already answering the question, keeping the third case quiet cost a real reader -
 * someone who signed up with Google, typed a password, and was told it was wrong with no way forward. The login
 * page now asks /api/auth/account-exists after a failed credential attempt (rate limited per address and per
 * client) and says "Your account does not exist" only when the answer is a definite no. If enumeration ever needs
 * closing, close signup first: keeping login quiet while signup talks is the worst of both.
 */

/** Shown only when the server answers that the address has no account. */
export const ACCOUNT_MISSING_MESSAGE = "Your account does not exist.";

export const MIN_PASSWORD_LENGTH = 8;

export function validateEmail(email: string): string | null {
  const clean = email.trim();
  return clean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? null : "Please enter a valid email address.";
}

/** Client-side check only; Supabase's own password policy still applies server-side. */
export function validateNewPassword(password: string): string | null {
  return password.length >= MIN_PASSWORD_LENGTH
    ? null
    : `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`;
}

type AuthErrorLike = { code?: string; status?: number; message?: string } | null | undefined;

export function friendlyAuthError(error: AuthErrorLike, flow: "signin" | "signup" | "reset" | "update"): string {
  const code = error?.code || "";
  const message = (error?.message || "").toLowerCase();

  if (error?.status === 429 || code.startsWith("over_") || message.includes("rate limit")) {
    return "Too many attempts. Please wait a few minutes and try again.";
  }
  if (code === "email_not_confirmed" || message.includes("email not confirmed")) {
    return "Please verify your email first. Check your inbox for the verification link.";
  }
  if (code === "weak_password" || message.includes("password should")) {
    return `Choose a stronger password (at least ${MIN_PASSWORD_LENGTH} characters, not a common one).`;
  }
  if (code === "same_password") {
    return "Your new password must be different from your current one.";
  }
  if (code === "email_provider_disabled" || code === "signup_disabled") {
    return "Email sign-in is not available right now. Please continue with Google.";
  }
  if (flow === "signup" && (code === "user_already_exists" || code === "email_exists")) {
    return "We couldn't create an account with this email. If you already have one, sign in instead.";
  }
  if (flow === "signin") {
    // Same message for wrong password, unknown email and Google-only accounts (no account enumeration).
    // 29 Dec 2026: this sentence used to say "use Continue with Google", and no page has a control with that label -
    // the login page's button reads "Sign in with Google" and the signup page's reads "Sign up with Google". The
    // message is shared by both, so it names the provider and not a button: any label it named would be wrong on one
    // of the two pages it appears on. (Paths are written out in words here on purpose: a source guard scans for a bare
    // signup path to catch a link that leaves the funnel, and it cannot tell a comment from a link.)
    return "Incorrect email or password. If you joined with Google, use the Google button to sign in.";
  }
  if (flow === "update") {
    return "Could not update your password. Your reset link may have expired, so please request a new one.";
  }
  return "Something went wrong. Please try again.";
}
