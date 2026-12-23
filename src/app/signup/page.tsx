"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import GuideHeader from "@/components/GuideHeader";
import { createClient } from "@/lib/supabase/client";
import { getValidReturnUrl, getValidatedAuthUser } from "@/lib/auth/session";
import { onboardingRedirectFor, resolvePostAuthDestination } from "@/lib/auth/onboarding";
import { getSiteUrl } from "@/lib/siteUrl";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import { phCapture } from "@/lib/analytics/posthog";
import { TERMS_ACK_STORAGE_KEY, TERMS_VERSION } from "@/lib/auth/terms";
import { validateEmail, validateNewPassword, friendlyAuthError, MIN_PASSWORD_LENGTH } from "@/lib/auth/passwordAuth";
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

const TERMS_REQUIRED_MESSAGE = "Please tick the box to confirm you have read the Terms & Conditions and Privacy Policy.";

export default function SignupPage() {
  const router = useRouter();

  const [next, setNext] = useState("/onboarding");
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const [emailSent, setEmailSent] = useState(false);
  // Owner order 6 Dec: signup is blocked until the user confirms they read the Terms and Privacy Policy.
  const [termsAccepted, setTermsAccepted] = useState(false);
  /**
   * Whether the reader has engaged with the form at all (owner's call, 21 Dec 2026).
   *
   * The terms sentence explains a disabled button, and it is shown as soon as the reader is actually filling the form -
   * a keystroke in either field, a submit attempt, or a tick and then an untick. What it no longer does is greet a guest
   * who has just arrived and touched nothing: live on 21 Dec the signup page opened with a red "Please tick the box" on
   * a pristine form, which reads as an error the reader has already caused. Same sentence, same colour, same place.
   */
  const [termsEngaged, setTermsEngaged] = useState(false);
  const [resendTimer, setResendTimer] = useState(0);
  // Set when /auth/callback sent the user here because their confirmation link was unusable:
  // they already signed up, so offer an email-only resend instead of a second signup.
  const [linkRecovery, setLinkRecovery] = useState(false);

  // Read search params via window.location (safe for static export)
  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const rawNext = params.get("returnTo") || params.get("return_to") || params.get("next");
      setNext(getValidReturnUrl(rawNext, "/onboarding"));
      if (params.get("reason") === "link_unusable") setLinkRecovery(true);
      // Carried over from /login ("New here? Create an account"): prefill only, nothing is sent.
      const carried = (params.get("email") || "").trim();
      if (carried && validateEmail(carried) === null) setEmail(carried);
      const queryError = params.get("error");
      if (queryError) {
        setError(queryError);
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

  // Auto-redirect if already logged in: one navigation, same onboarding rule as /login and /auth/callback.
  // Reads the destination itself so it never navigates with the initial "/onboarding" before params load.
  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const destination = getValidReturnUrl(
      params.get("returnTo") || params.get("return_to") || params.get("next"),
      "/onboarding"
    );
    getValidatedAuthUser().then(async (user) => {
      if (cancelled || !user) return;
      const target = await resolvePostAuthDestination(createClient(), user.id, destination).catch(() =>
        onboardingRedirectFor(destination)
      );
      if (!cancelled) router.replace(target);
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

  const verifyRedirectUrl = () => {
    const origin = typeof window !== "undefined" && window.location.origin ? window.location.origin : getSiteUrl();
    return `${origin}/auth/callback?returnTo=${encodeURIComponent(next)}`;
  };

  // Real Supabase email + password signup (email verification enforced by Supabase + middleware)
  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (!termsAccepted) {
      setTermsEngaged(true);
      setError(TERMS_REQUIRED_MESSAGE);
      return;
    }
    const validationError = validateEmail(cleanEmail) || validateNewPassword(password);
    if (validationError) {
      setError(validationError);
      return;
    }

    setLoading(true);
    setError("");
    trackFunnelEvent("signup_started", { path: "/signup" });
    phCapture("signup_started", { method: "email" });

    try {
      // Server-enforced consent: /api/auth/signup refuses unless termsAccepted is true, then signs the user up.
      const supabase = createClient();
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanEmail, password, termsAccepted, emailRedirectTo: verifyRedirectUrl() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok && !body?.error) {
        setError(friendlyAuthError(null, "signup"));
        return;
      }
      const signUpError = body?.error ?? null;
      const data = { user: body?.user ?? null, session: body?.session ?? null } as { user: { identities?: unknown[] } | null; session: { access_token: string; refresh_token: string } | null };

      if (signUpError) {
        setError(signUpError.code === "terms_not_accepted" ? TERMS_REQUIRED_MESSAGE : friendlyAuthError(signUpError, "signup"));
        return;
      }

      // GoTrue answers an already-registered address (including Google-only accounts) with an
      // obfuscated user object and NO error, and sends no verification email: identities is an
      // empty array. Showing "Check your inbox" there is a lie — nothing was created or sent.
      if (data?.user && Array.isArray((data.user as { identities?: unknown[] }).identities) && (data.user as { identities: unknown[] }).identities.length === 0) {
        setError(friendlyAuthError({ code: "user_already_exists" }, "signup"));
        return;
      }

      if (!data?.user && !data?.session) {
        // No error but also no user and no session: nothing was created or sent. Never fake success.
        setError(friendlyAuthError(null, "signup"));
        return;
      }

      if (data?.session) {
        // Project has email confirmation off: store the session in the browser, then continue through the shared post-auth routing.
        await supabase.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
        router.replace(`/auth/callback?returnTo=${encodeURIComponent(next)}`);
        return;
      }

      setPassword("");
      setEmailSent(true);
      setResendTimer(30);
    } catch {
      setError(friendlyAuthError(null, "signup"));
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: email.trim(),
        options: { emailRedirectTo: verifyRedirectUrl() },
      });
      if (resendError) {
        setError(friendlyAuthError(resendError, "signup"));
        return;
      }
      setResendTimer(30);
    } catch {
      setError(friendlyAuthError(null, "signup"));
    } finally {
      setLoading(false);
    }
  };

  // Recovery state: email-only resend, no password re-entry. Sends only on the user's click.
  const handleRecoveryResend = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    const validationError = validateEmail(cleanEmail);
    if (validationError) {
      setError(validationError);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const supabase = createClient();
      const { error: resendError } = await supabase.auth.resend({
        type: "signup",
        email: cleanEmail,
        options: { emailRedirectTo: verifyRedirectUrl() },
      });
      if (resendError) {
        setError(friendlyAuthError(resendError, "signup"));
        return;
      }
      setLinkRecovery(false);
      setEmailSent(true);
      setResendTimer(30);
    } catch {
      setError(friendlyAuthError(null, "signup"));
    } finally {
      setLoading(false);
    }
  };

  // Real Supabase Google OAuth
  const handleGoogle = async () => {
    if (!termsAccepted) {
      setTermsEngaged(true);
      setError(TERMS_REQUIRED_MESSAGE);
      return;
    }
    setGoogleLoading(true);
    setError("");
    trackFunnelEvent("signup_started", { path: "/signup", metadata: { method: "google" } });
    phCapture("signup_started", { method: "google" });
    // The box was ticked: remember it across the Google redirect so /auth/callback can record it for a new account.
    try {
      sessionStorage.setItem(TERMS_ACK_STORAGE_KEY, TERMS_VERSION);
    } catch {}

    try {
      const supabase = createClient();
      const origin = typeof window !== "undefined" && window.location.origin ? window.location.origin : getSiteUrl();
      const redirectUrl = `${origin}/auth/callback?returnTo=${encodeURIComponent(next)}`;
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

  /**
   * The tick is the only thing standing between a filled form and a working button, so say so while that is true.
   * The button keeps the product rule it has always had (submit stays disabled until the box is ticked, pinned by
   * scripts/test-auth-presentation.ts); what was missing is the reason, and the reason already has a sentence.
   *
   * When it appears changed twice. Live walk, 18 Dec: at 390 the button was disabled with nothing on screen saying why,
   * and the old gate needed BOTH fields filled before it explained itself - so the sentence was shown for as long as it
   * was the reason, including on arrival. Live, 21 Dec: that meant every guest met a red "Please tick the box" on a
   * pristine form, reading as an error they had already caused at the moment the demo hands them to signup.
   *
   * Owner's call, 21 Dec 2026: nothing on a pristine arrival, and the sentence from the first engagement - a keystroke
   * in either field, a submit attempt, or a tick and then an untick. It is still an error about an attempted submit, so
   * it is announced as one (role="alert") rather than as a status, and only once it is actually being shown.
   */
  const showTermsHint = !termsAccepted && termsEngaged;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-between relative overflow-x-hidden">
      <GuideHeader />
      <main
        id="main-content"
        className="flex-1 flex items-end sm:items-center justify-center p-0 sm:p-4 text-[#0F172A] font-sans relative"
      >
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
          data-testid="signup-auth-card"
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
          {/* Owner, 16 Dec 2026: the heading drops the word "free" - "Join Career Monke". Copy only; nothing else on
              this card changes. */}
          <h1 id="auth-title" className="au-h">Join <b>Career Monke</b></h1>

          {/* Readable red-tinted error notification banner */}
          {error && (
            <div
              data-testid="auth-error-banner"
              id="signup-error-msg"
              role="alert"
              className="bg-[#FEF2F2] border border-[#FECACA] rounded-[8px] p-3 mb-3 flex items-start gap-2.5 text-[14px] text-[#B91C1C]"
            >
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#DC2626]" />
              <span className="leading-snug">{error}</span>
            </div>
          )}

          {emailSent ? (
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
                  We sent a verification link to <strong className="text-[#166534]">{email}</strong>. Open it to confirm your email and finish signing up.
                </p>
              </div>

              <div className="pt-2 flex flex-col items-center gap-2">
                <button
                  type="button"
                  disabled={resendTimer > 0 || loading}
                  onClick={handleResend}
                  className="min-h-[44px] inline-flex items-center gap-1.5 text-xs font-semibold text-[#166534] hover:text-[#14532D] disabled:opacity-50 cursor-pointer rounded-lg px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E]"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                  <span>
                    {resendTimer > 0 ? `Resend link in ${resendTimer}s` : "Resend verification link"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEmailSent(false);
                    setError("");
                  }}
                  className="min-h-[44px] text-xs text-[#15803D] hover:underline px-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22C55E] cursor-pointer"
                >
                  Use a different email
                </button>
              </div>
            </div>
          ) : (
            <div className="au-f">
              {linkRecovery && (
                <form
                  data-testid="link-recovery-resend"
                  onSubmit={handleRecoveryResend}
                  className="space-y-3 rounded-[12px] border border-[#E5E7EB] bg-[#F8FAFC] p-4"
                  noValidate
                >
                  <p className="text-[13px] text-[#374151]">
                    Already signed up? Enter your email and we will send a new verification link. No password needed.
                  </p>
                  <label htmlFor="recovery-email" className="sr-only">
                    Email for a new verification link
                  </label>
                  <input
                    id="recovery-email"
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      if (error) setError("");
                    }}
                    placeholder="Email"
                    autoComplete="email"
                    className="w-full h-[48px] min-h-[48px] rounded-[8px] border border-[#E5E7EB] bg-white px-4 text-[14px] text-[#0F172A] placeholder-[#9CA3AF] focus:border-[#2563EB] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={loading || googleLoading}
                    className="w-full h-[48px] min-h-[48px] rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[14px] font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {loading ? "Sending…" : "Resend verification link"}
                  </button>
                </form>
              )}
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
                    <span>Sign up with Google</span>
                  </>
                )}
              </button>

              {/* Plain small grey "OR", no horizontal divider lines */}
              <div className="au-or" aria-hidden="true">OR</div>

              {/* Email input: 48px high, #F7F8F9 fill, 8px radius, 14px text, placeholder "Email", accessible sr-only label */}
              <form onSubmit={handleEmailSubmit} className="au-f" noValidate>
                <div className="au-f">
                  <label htmlFor="signup-email" className="sr-only">
                    Email
                  </label>
                  <input
                    id="signup-email"
                    type="email"
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? "signup-error-msg" : undefined}
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value);
                      setTermsEngaged(true);
                      if (error) setError("");
                    }}
                    placeholder="Email"
                    autoComplete="email"
                    required
                    className="au-field"
                  />
                  <PasswordInput
                    variant="sheet"
                    id="signup-password"
                    value={password}
                    onChange={(v) => {
                      setPassword(v);
                      setTermsEngaged(true);
                      if (error) setError("");
                    }}
                    autoComplete="new-password"
                    placeholder={`Password (${MIN_PASSWORD_LENGTH}+ characters)`}
                    minLength={MIN_PASSWORD_LENGTH}
                    invalid={Boolean(error)}
                    describedBy={error ? "signup-error-msg" : undefined}
                  />
                </div>
                <label className="au-chk" htmlFor="signup-terms">
                  <input
                    id="signup-terms"
                    data-testid="signup-terms-checkbox"
                    type="checkbox"
                    checked={termsAccepted}
                    onChange={(e) => {
                      setTermsAccepted(e.target.checked);
                      // Unticking after a tick is an engagement: the reader has now seen the box and left it unticked.
                      if (!e.target.checked) setTermsEngaged(true);
                      if (error) setError("");
                    }}
                    required
                  />
                  <span>
                    I have read and agree to the{" "}
                    <Link href="/terms-and-conditions" target="_blank" rel="noopener noreferrer">
                      Terms &amp; Conditions
                    </Link>{" "}
                    and{" "}
                    <Link href="/privacy-policy" target="_blank" rel="noopener noreferrer">
                      Privacy Policy
                    </Link>
                  </span>
                </label>
                {showTermsHint && (
                  <p
                    id="signup-terms-hint"
                    data-testid="signup-terms-hint"
                    role="alert"
                    className="mt-1.5 text-[13px] leading-snug text-[#B91C1C]"
                  >
                    {TERMS_REQUIRED_MESSAGE}
                  </p>
                )}


                {/* Primary button: 48px high, 8px radius, our blue #2563EB, white semibold text.
                    aria-describedby: the button is disabled by the tick, so the tick's sentence is its description -
                    a screen reader reaching a dead button hears why instead of nothing. */}
                <button
                  type="submit"
                  disabled={loading || googleLoading || !termsAccepted}
                  aria-describedby={showTermsHint ? "signup-terms-hint" : undefined}
                  className="au-go"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-white" />
                      <span>Creating account…</span>
                    </>
                  ) : (
                    <span>Create account</span>
                  )}
                </button>
              </form>
            </div>
          )}

          {/* Account switch:
              - Mobile: white background with 1px #E5E7EB border
              - Desktop: full-width 48px light-grey filled box (#F3F4F5), 8px radius, border-transparent
              - Regular text with bold blue Sign in link
          */}
          {/* Owner, 16 Dec 2026: the signup card offers both choices, and they are a branch, not a detour.
              "Sign up" is the form above - it continues to payment and never passes through the demo. "View demo"
              opens the demo's category step, and the demo's Apply brings the reader back here with the job they were
              looking at (src/app/jobs/page.tsx pushes /signup?next=<job>), so the chain is category -> demo -> signup
              -> payment -> preferences, which is the order he asked for. */}
          <p className="au-sw">
            <Link data-testid="signup-view-demo" href="/demo">
              View demo
            </Link>
            <span aria-hidden="true"> · </span>
            <span>Already a member?</span>{" "}
            <Link
              href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"}
            >
              Sign in
            </Link>
          </p>
        </div>
      </main>
    </div>
  );
}
