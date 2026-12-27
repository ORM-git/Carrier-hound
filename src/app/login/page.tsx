"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { awaitWithBound, hardNavigate, TERMINAL_BOUND_MS } from "@/lib/navigation/hardNavigate";
import GuideHeader from "@/components/GuideHeader";
import { createClient } from "@/lib/supabase/client";
import { getValidatedAuthUser } from "@/lib/auth/session";
import { getValidReturnUrl } from "@/lib/auth/returnTo";
import { consumeSessionLost } from "@/lib/auth/sessionLoss";
import { onboardingRedirectFor, resolvePostAuthDestination } from "@/lib/auth/onboarding";
import AppLoadScreen from "@/components/auth/AppLoadScreen";
import { getSiteUrl } from "@/lib/siteUrl";
import { validateEmail, friendlyAuthError, ACCOUNT_MISSING_MESSAGE } from "@/lib/auth/passwordAuth";
import PasswordInput from "@/components/auth/PasswordInput";
import "@/styles/sora-local.css";
import "@/styles/auth-sheet.css";
import { X, Loader2, CheckCircle2, AlertCircle, RefreshCw } from "lucide-react";

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="shrink-0">
      <path
        d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z"
        fill="#4285F4"
      />
      <path
        d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z"
        fill="#34A853"
      />
      <path
        d="M3.964 10.71A5.41 5.41 0 013.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 000 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"
        fill="#FBBC05"
      />
      <path
        d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 00.957 4.958L3.964 6.29C4.672 4.163 6.656 3.58 9 3.58z"
        fill="#EA4335"
      />
    </svg>
  );
}

/**
 * True only when the server says the address has no account. An unknown answer (a rate limit, a failed lookup, a
 * malformed address) is not "no account": it stays false here so the page keeps its generic message rather than
 * telling a real reader their account does not exist.
 */
async function accountDoesNotExist(email: string): Promise<boolean> {
  try {
    const res = await fetch("/api/auth/account-exists", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => null);
    return body?.exists === false;
  } catch {
    return false;
  }
}

export default function LoginPage() {
  const router = useRouter();

  const [next, setNext] = useState("/jobs");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState("");
  // Shown after a failed password sign-in: same message for every failure (no account enumeration), plus a sign-up path.
  const [signinFailed, setSigninFailed] = useState(false);
  const [password, setPassword] = useState("");
  const [mode, setMode] = useState<"signin" | "forgot" | "resetSent">("signin");
  const [resendTimer, setResendTimer] = useState(0);
  // A signed-in hand-off keeps the load screen up instead of flashing the form again while /auth/callback takes
  // over (owner, 14 Dec, verbatim: "After signin - load screen").
  const [enteringApp, setEnteringApp] = useState(false);
  // Owner, 14 Dec: a visitor who tries to sign up from here gets one more step first - see the demo, or sign up.

  // Read search params via window.location (safe for static export)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const rawNext = params.get("returnTo") || params.get("return_to") || params.get("next");
      setNext(getValidReturnUrl(rawNext, "/jobs"));
      const queryError = params.get("error");
      // Consumed on every visit, not only when it is shown: a marker left behind by an ?error= visit would resurface
      // on a later visit as "your session ended" for a sign-out that may have been the reader's own, days earlier.
      const lost = consumeSessionLost();
      if (queryError) {
        setError(queryError);
      } else if (lost) {
        // Owner report 13 Dec: a session destroyed underneath the reader used to land on a bare login form, which
        // reads as the product forgetting them. Say what happened; the returnTo above still sends them back.
        setError("Your session ended unexpectedly. Sign in again to pick up where you left off.");
      }
    }
  }, []);

  // Keyboard Escape navigation back to home
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        router.push("/");
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [router]);

  // Auto-redirect if already logged in: one navigation, same onboarding rule as /auth/callback.
  // Reads the destination itself so it never navigates with the initial "/jobs" before params load.
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const destination = getValidReturnUrl(
      params.get("returnTo") || params.get("return_to") || params.get("next"),
      "/jobs"
    );
    // Server-validated: a stale/expired cookie must render the form, not bounce to /jobs.
    getValidatedAuthUser().then(async (user) => {
      if (cancelled || !user) return;
      /* A terminal exit: the reader has signed in and has nothing to do but wait. The read is bounded and the exit
         replaces the document, so a stalled answer or a stalled route cannot leave them on the sign-in sheet. The
         fallback is the one this path already used for a failed read - onboarding's own redirect, which a finished
         account is bounced out of immediately. */
      const target = await awaitWithBound(
        resolvePostAuthDestination(createClient(), user.id, destination),
        TERMINAL_BOUND_MS,
        "Post-sign-in destination"
      ).catch(() => onboardingRedirectFor(destination));
      if (!cancelled) hardNavigate(target);
    });
    return () => {
      cancelled = true;
    };
  }, [router]);

  // Resend cooldown timer
  useEffect(() => {
    if (resendTimer > 0) {
      const interval = setInterval(() => setResendTimer((t) => t - 1), 1000);
      return () => clearInterval(interval);
    }
  }, [resendTimer]);

  const callbackUrl = (returnTo: string) => {
    const origin = typeof window !== "undefined" && window.location.origin ? window.location.origin : getSiteUrl();
    return `${origin}/auth/callback?returnTo=${encodeURIComponent(returnTo)}`;
  };

  // Auth telemetry for the credential-stuffing monitor (fire-and-forget, never blocks sign-in).
  const reportAuthEvent = (event: "password_signin" | "password_reset_request", cleanEmail: string) => {
    fetch("/api/auth/security-event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, email: cleanEmail }),
      keepalive: true,
    }).catch(() => {});
  };

  // Real Supabase email + password sign-in
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    const emailError = validateEmail(cleanEmail);
    if (emailError || !password) {
      setError(emailError || "Please enter your password.");
      return;
    }

    setLoading(true);
    setError("");
    setSigninFailed(false);
    reportAuthEvent("password_signin", cleanEmail);

    try {
      const supabase = createClient();
      const { error: signInError } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
      if (signInError) {
        // Owner, 18 Dec (mam's list item 3): a reader who signed up with Google types a password, is told it is
        // wrong, and has no way forward. Only AFTER a failed attempt - never before one - ask whether the address
        // has an account at all, and say so when it does not. Every other failure keeps the one generic message,
        // and the wrong-password message on a verified address stays exactly as it was.
        const code = String((signInError as { code?: string }).code ?? "");
        const message = String(signInError.message ?? "").toLowerCase();
        const credentialFailure = code === "invalid_credentials" || message.includes("invalid login credentials");
        if (credentialFailure && (await accountDoesNotExist(cleanEmail))) {
          setError(ACCOUNT_MISSING_MESSAGE);
          setSigninFailed(true);
          setLoading(false);
          return;
        }
        setError(friendlyAuthError(signInError, "signin"));
        setSigninFailed(true);
        setLoading(false);
        return;
      }
      // Same post-auth path as Google: /auth/callback applies the onboarding/returnTo routing.
      setEnteringApp(true);
      router.replace(`/auth/callback?returnTo=${encodeURIComponent(next)}`);
    } catch {
      setError(friendlyAuthError(null, "signin"));
      setLoading(false);
    }
  };

  // Password recovery: Supabase emails a link that lands on /auth/reset-password via the callback.
  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    const emailError = validateEmail(cleanEmail);
    if (emailError) {
      setError(emailError);
      return;
    }

    setLoading(true);
    setError("");
    reportAuthEvent("password_reset_request", cleanEmail);

    try {
      const supabase = createClient();
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: callbackUrl("/auth/reset-password"),
      });
      if (resetError) {
        setError(friendlyAuthError(resetError, "reset"));
        return;
      }
      setMode("resetSent");
      setResendTimer(30);
    } catch {
      setError(friendlyAuthError(null, "reset"));
    } finally {
      setLoading(false);
    }
  };

  // Real Supabase Google OAuth
  const handleGoogle = async () => {
    setGoogleLoading(true);
    setError("");

    try {
      const supabase = createClient();
      const redirectUrl = callbackUrl(next);
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: redirectUrl,
        },
      });

      if (oauthError) {
        setError(oauthError.message);
        setGoogleLoading(false);
      }
    } catch (err: any) {
      setError(err?.message || "Could not initialize Google Sign In.");
      setGoogleLoading(false);
    }
  };

  return enteringApp ? (
    <AppLoadScreen
      label="Signing you in to Career Monke…"
      detail="Verifying your secure credentials. This only takes a moment."
      testId="login-load-screen"
    />
  ) : (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between relative overflow-x-hidden">
      <GuideHeader />
      <main
        id="main-content"
        className="flex-1 flex items-end sm:items-center justify-center p-0 sm:p-4 text-[#0F172A] font-sans relative"
      >
        {/* Owner, 15 Dec: the sign-up interstitial is gone with the guest demo, so the card is the only dialog and
            "Sign up now" navigates straight to the form. */}
        <>
            {/* Dimmed backdrop over existing auth-route page */}
            <div
              data-testid="auth-backdrop"
              aria-hidden="true"
              onClick={() => router.push("/")}
              className="fixed inset-0 bg-[#F8FAFC] z-[70] animate-auth-backdrop cursor-pointer"
            />

            {/* Modal-style white surface:
                - Mobile: bottom-anchored drawer, full viewport width (no side margins), 20px top corners, 0px bottom corners, respect safe area, vertical scroll on short screens
                - Desktop: centred 488px max-width card, 24px radius, 48px top / 32px sides / 32px bottom, 424px content width
            */}
            <div
              data-testid="login-auth-card"
              role="dialog"
              aria-modal="true"
              aria-labelledby="auth-title"
              className="fixed bottom-0 left-0 right-0 sm:relative sm:bottom-auto sm:left-auto sm:right-auto cm-auth z-[71] w-full max-w-full sm:max-w-[420px] m-0 sm:mx-auto bg-white rounded-t-[22px] rounded-b-none sm:rounded-[24px] pt-[30px] px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:pt-9 sm:px-8 sm:pb-7 my-0 sm:my-4 max-h-[92vh] sm:max-h-[calc(100vh_-_8rem_-_var(--cm-cookie-notice-height,0px))] overflow-y-auto animate-auth-modal"
            >
              {/* Top-right dark circular close control */}
              <Link
                href="/"
                aria-label="Close and return to home"
                className="au-x"
              >
                <X className="w-[14px] h-[14px] text-white" aria-hidden="true" />
              </Link>

              {/* Heading: centred 24px light text, brand bold inline */}
              <h1 id="auth-title" className="au-h">Welcome to <b>Career Monke</b></h1>

              {/* Readable red-tinted error notification banner */}
              {error && (
                <div
                  data-testid="auth-error-banner"
                  id="login-error-msg"
                  role="alert"
                  className="bg-[#FEF2F2] border border-[#FECACA] rounded-[8px] p-3 mb-3 flex items-start gap-2.5 text-[14px] text-[#B91C1C]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#DC2626]" />
                  <span className="leading-snug">{error}</span>
                </div>
              )}
              {signinFailed && error && (
                <p className="text-[14px] text-[#475569]" data-testid="auth-signup-hint">
                  New here?{" "}
                  <a className="font-semibold text-[#1C41BA] underline" href={`/signup?email=${encodeURIComponent(email.trim())}&next=%2Fjobs`}>
                    Create an account
                  </a>
                </p>
              )}

              {mode === "resetSent" ? (
                <div
                  data-testid="auth-email-sent"
                  data-ph-mask=""
                  className="bg-[#F0FDF4] border border-[#BBF7D0] rounded-[16px] p-6 text-center space-y-4"
                >
                  <div className="w-12 h-12 rounded-full bg-[#DCFCE7] text-[#16A34A] flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div className="space-y-1">
                    <h2 className="font-bold text-[16px] text-[#166534]">Check your inbox</h2>
                    <p className="text-[13px] text-[#15803D] max-w-sm mx-auto">
                      If an account exists for <strong className="text-[#166534]">{email}</strong>, we sent a link to reset your password.
                    </p>
                  </div>

                  <div className="pt-2 flex flex-col items-center gap-2">
                    <button
                      type="button"
                      disabled={resendTimer > 0 || loading}
                      onClick={handleResetRequest}
                      className="min-h-[44px] inline-flex items-center gap-1.5 text-xs font-semibold text-[#166534] hover:text-[#14532D] disabled:opacity-50 cursor-pointer rounded-lg px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                      <span>{resendTimer > 0 ? `Resend link in ${resendTimer}s` : "Resend reset link"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMode("signin");
                        setError("");
                      }}
                      className="min-h-[44px] text-xs text-[#15803D] hover:underline px-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E] cursor-pointer"
                    >
                      Back to sign in
                    </button>
                  </div>
                </div>
              ) : (
                <div className="au-f">
                  {/* Google button: full width, 48px high, white, 1px #E5E7EB border, 8px radius */}
                  <button
                    type="button"
                    onClick={handleGoogle}
                    disabled={googleLoading || loading}
                    className="au-so"
                  >
                    {googleLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-[#64748B]" />
                        <span>Connecting to Google…</span>
                      </>
                    ) : (
                      <>
                        <GoogleIcon />
                        <span>Sign in with Google</span>
                      </>
                    )}
                  </button>

                  {/* Plain small grey "OR", no horizontal divider lines */}
                  <div className="au-or" aria-hidden="true">OR</div>

                  {/* Email input: 48px high, #F7F8F9 fill, 8px radius, 14px text, placeholder "Email", accessible sr-only label */}
                  <form onSubmit={mode === "forgot" ? handleResetRequest : handleEmailSubmit} className="au-f" noValidate>
                    {mode === "forgot" && (
                      <p className="text-[13px] text-[#4B5563] text-center">
                        Enter your email and we&apos;ll send you a link to reset your password.
                      </p>
                    )}
                    <div className="au-f">
                      <label htmlFor="login-email" className="sr-only">
                        Email
                      </label>
                      <input
                        id="login-email"
                        type="email"
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? "login-error-msg" : undefined}
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (error) setError("");
                        }}
                        placeholder="Email"
                        autoComplete="email"
                        required
                        className="au-field"
                      />
                      {mode === "signin" && (
                        <PasswordInput
                        variant="sheet"
                          id="login-password"
                          value={password}
                          onChange={(v) => {
                            setPassword(v);
                            if (error) setError("");
                          }}
                          autoComplete="current-password"
                          invalid={Boolean(error)}
                          describedBy={error ? "login-error-msg" : undefined}
                        />
                      )}
                    </div>

                    {/* Primary button: 48px high, 8px radius, our blue #2563EB, white semibold text */}
                    <button
                      type="submit"
                      disabled={loading || googleLoading}
                      className="au-go"
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin text-white" />
                          <span>{mode === "forgot" ? "Sending link…" : "Signing in…"}</span>
                        </>
                      ) : (
                        <span>{mode === "forgot" ? "Send reset link" : "Sign in"}</span>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setMode(mode === "forgot" ? "signin" : "forgot");
                        setError("");
                      }}
                      className="au-fp"
                    >
                      {mode === "forgot" ? "Back to sign in" : "Forgot password?"}
                    </button>
                  </form>
                </div>
              )}

              {/* Account switch:
                  - Mobile: white background with 1px #E5E7EB border
                  - Desktop: full-width 48px light-grey filled box (#F3F4F5), 8px radius, border-transparent
                  - Regular text with bold blue Sign up link
              */}
              <p className="au-sw">
                <span>Not a member?</span>{" "}
                <button
                  type="button"
                  onClick={() => router.push(next ? `/signup?next=${encodeURIComponent(next)}` : "/signup")}
                  className="font-semibold text-[#1C41BA] underline"
                  data-testid="login-signup-link"
                >
                  Sign up now
                </button>
              </p>
            </div>
        </>
      </main>

    </div>
  );
}
