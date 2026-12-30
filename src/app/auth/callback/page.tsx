"use client";

import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { getValidReturnUrl } from "@/lib/auth/returnTo";
import { resolvePostAuthDestination, startRedirectFor } from "@/lib/auth/onboarding";
import { clearSignupDestinationCookie, readSignupDestination } from "@/lib/auth/signupDestination";
import { termsGateDestination } from "@/lib/auth/termsGate";
import { clearCandidateProfileMemoryCache } from "@/lib/resume/storage";
import { hasAnalyticsConsent, trackFunnelEvent } from "@/lib/analytics/funnel";
import { phCapture } from "@/lib/analytics/posthog";
import BrandIcon from "@/components/BrandIcon";
import AppLoadScreen from "@/components/auth/AppLoadScreen";
import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { claimSignIn } from "@/lib/analytics/signInOnce";
import { markJustSignedUp } from "@/lib/auth/justSignedUp";
import { forgetDemoTourTaken } from "@/lib/demo/demoFunnel";

// Hard ceiling for the whole callback: it always ends in a redirect or the error state, never a spinner.
const CALLBACK_DEADLINE_MS = 10_000;

export default function AuthCallbackPage() {
  const router = useRouter();
  // The callback runs exactly once per mount: showing the error state must not restart it.
  const routerRef = useRef(router);
  routerRef.current = router;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let resolved = false;
    let cancelled = false;
    let navigated = false;
    let signedIn = false;

    // Read search params via window.location (safe for static export)
    const search = typeof window !== "undefined" ? window.location.search : "";
    const params = new URLSearchParams(search);
    const carriedParam = params.get("returnTo") || params.get("return_to") || params.get("next");
    // Owner walk, 19 Dec 2026: the emailed link came back with no destination on it, so this default (/jobs) took over
    // and the reader landed on payment with the category and the demo skipped. The sign-up writes the destination to a
    // cookie as well (src/lib/auth/signupDestination.ts); it is read only when the arrival names nothing, so a link
    // that does carry a destination always wins, and it is cleared the moment it is used.
    const carriedCookie = carriedParam
      ? ""
      : readSignupDestination(typeof document !== "undefined" ? document.cookie : "");
    if (carriedCookie) clearSignupDestinationCookie();
    const next = getValidReturnUrl(carriedParam || carriedCookie, "/jobs");
    const code = params.get("code");
    // Email confirmation links can carry a token_hash instead of a PKCE code: that form
    // verifies without the initiating browser's storage, so it works across browsers.
    const tokenHash = params.get("token_hash");
    const otpType = params.get("type");

    const supabase = createClient();

    // Raw SDK errors (e.g. a missing PKCE verifier) are meaningless to users. The link is
    // genuinely unusable, so fail closed with copy that explains why and where to recover.
    const LINK_UNUSABLE_MESSAGE =
      "This sign-in link has expired or was opened in a different browser than the one you signed up in. Please request a new verification link.";
    const isLinkUnusable = (err: any) => {
      const msg = String(err?.message || err || "");
      return /code verifier/i.test(msg) || /expired|invalid/i.test(msg);
    };
    // The code branch also serves Google OAuth: only a verifier-specific failure means the
    // signup confirmation link itself is unusable. Other exchange errors are not signup problems.
    const isVerifierMissing = (err: any) => /code verifier/i.test(String(err?.message || err || ""));
    // verifyOtp is accepted only for email-confirmation types this callback serves (signup
    // confirmation and its resend); invite/recovery/magic-link flows keep their own paths.
    const EMAIL_OTP_TYPES = new Set(["signup", "email"]);

    let deferTimeoutId: ReturnType<typeof setTimeout> | null = null;

    const navigate = (destination: string) => {
      if (cancelled || navigated) return;
      navigated = true;
      // This reader just chose Sign up and finished it here, so /start continues them to the category step instead of asking
      // again which of its two options they want. One-shot: /start reads and clears it on its first render.
      if (destination.startsWith("/start")) {
        markJustSignedUp();
        // Owner, 30 Dec 2026: the demo's "tour taken" stamp is the browser's and outlives the account, so a reader who
        // deleted an account and signed up again was told the tour was behind them and their category pick landed on
        // the feed with the demo's cards open and no five steps. This is the one moment a new account is signed in and
        // sent into the funnel, so it is where the stamp is cleared - before /start, because a redirect that never
        // reaches /start would otherwise leave it in place. The tour itself is untouched: it already runs where it works.
        forgetDemoTourTaken();
      }
      clearCandidateProfileMemoryCache();
      if (typeof window !== "undefined") {
        try {
          localStorage.removeItem("careermonke_candidate_profile");
        } catch {}
      }
      const router = routerRef.current;
      router.replace(destination);
    };

    // Error paths: one navigation, no onboarding check.
    const finish = (destination: string) => {
      if (!cancelled && !resolved) {
        resolved = true;
        navigate(destination);
      }
    };

    // Every successful sign-in path: claim the single navigation now, then send accounts that have not
    // completed onboarding to /onboarding (keeping `next` for afterwards). `defer` keeps Supabase queries
    // out of the onAuthStateChange callback.
    const finishSignedIn = (userId: string | null | undefined, defer = false) => {
      if (cancelled || resolved) return;
      resolved = true;
      signedIn = true;
      const run = () => {
        if (cancelled) return;
        // New accounts that have not accepted the Terms go to the accept page first (never throws; null = continue).
        termsGateDestination(supabase, next)
          .then((gate) =>
            gate ?? resolvePostAuthDestination(supabase, userId, next).catch(() => startRedirectFor(next))
          )
          .then(navigate)
          // Terminal catch: this is the only promise chain in this file without one. A rejection from
          // termsGateDestination, or a throw inside navigate itself, used to surface as an unhandledrejection -
          // reported, but never routed anywhere, so the reader stayed on the spinner. onUnexpected ends it the way
          // every other failure on this page ends: back to /login with the retry copy (owner walk, 23 Dec 2026).
          .catch(onUnexpected);
      };
      if (defer) deferTimeoutId = setTimeout(run, 0);
      else run();
    };

    // 1. Listen for auth state changes (automatically catches hash token / magic link)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event: any, session: any) => {
      if (cancelled || resolved) return;
      if (session && (event === "SIGNED_IN" || event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED")) {
        // Claim only when the row can actually be written: trackFunnelEvent is a no-op without consent, and a
        // claim spent there is a signup the funnel never gets. SignupFunnelCatchUp records it on the next page
        // load that can.
        if (event === "SIGNED_IN" && hasAnalyticsConsent() && claimSignIn("funnel", session.user) === "signup") {
          trackFunnelEvent("signup_completed", { path: "/auth/callback" });
        }
        finishSignedIn(session.user?.id, true);
      }
    });

    let hashTimeoutId: ReturnType<typeof setTimeout> | null = null;
    let fallbackTimeoutId: ReturnType<typeof setTimeout> | null = null;

    // Anything that stalls or throws (code exchange, session read, the post-sign-in status lookup) ends here:
    // a signed-in user fails closed to onboarding (same as a failed status lookup), everyone else sees the error.
    const deadlineId = setTimeout(() => {
      if (cancelled || navigated) return;
      // Same rule as the success path: an unfinished account goes through /start, which decides paid vs unpaid, so a
      // stalled status lookup cannot drop a reader on the preferences screen before paying (owner, 16 Dec 2026).
      if (signedIn) navigate(startRedirectFor(next));
      else {
        resolved = true;
        setFailed(true);
      }
    }, CALLBACK_DEADLINE_MS);

    // A failure raised by the provider arrives as ?error=... instead of a code - most often a stale or missing
    // OAuth state, which is what a second tab produces when both tabs start a sign-in and one callback is consumed
    // first (owner report 13 Dec: "OAuth state not found or expired" as a full-page error). It is recoverable by
    // signing in again, so it goes back to /login with the retry copy this page already uses, never to the error
    // state: a reader should not be stranded on a full-page error for a sign-in they can simply repeat.
    const RETRY_MESSAGE = "Could not complete sign-in. Please try again.";
    const backToLogin = () =>
      finish(`/login?returnTo=${encodeURIComponent(next)}&error=${encodeURIComponent(RETRY_MESSAGE)}`);

    const handleAuth = async () => {
      // 0. The provider's own error, before any exchange is attempted.
      if (params.get("error")) {
        console.error("[Auth Callback] provider error:", params.get("error"), params.get("error_description") || "");
        // The only record of this used to be the console line above, and nothing collects console.error: the global
        // reporter listens to `error` and `unhandledrejection` only. So a failure that silently bounces to /login and
        // succeeds on retry was unmeasurable, and the one case we knew of came from a screen recording rather than
        // from telemetry. phCapture is consent-gated at the source, so this cannot fire for a reader who has not
        // accepted, and it is a signal rather than a pageview: it exists only on this branch.
        //
        // The CODE only. `error_description` can carry a URL with a state value in it, and a state is a credential
        // fragment - it does not belong in analytics.
        phCapture("auth_callback_provider_error", {
          error: String(params.get("error") || "").slice(0, 64),
          provider: String(params.get("provider") || "").slice(0, 32),
        });
        backToLogin();
        return;
      }

      // 1. token_hash confirmation (works from any browser; no stored verifier needed)
      if (tokenHash && otpType) {
        if (!EMAIL_OTP_TYPES.has(otpType)) {
          finish(`/signup?error=${encodeURIComponent(LINK_UNUSABLE_MESSAGE)}&reason=link_unusable`);
          return;
        }
        const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: otpType } as any);
        if (cancelled || resolved) return;
        if (!error && data?.session) {
          if (hasAnalyticsConsent() && claimSignIn("funnel", data.session.user) === "signup") {
            trackFunnelEvent("signup_completed", { path: "/auth/callback", metadata: { method: "token_hash" } });
          }
          finishSignedIn(data.session.user?.id);
          return;
        }
        if (!error) {
          // verifyOtp succeeded but returned no session: fail closed, never route as signed in.
          console.error("[Auth Callback] verifyOtp returned no session");
          finish(`/login?error=${encodeURIComponent("Could not authenticate session. Please try again.")}`);
          return;
        }
        // Never log the token_hash itself; only the error message.
        console.error("[Auth Callback] verifyOtp error:", error.message || error);
        if (isLinkUnusable(error)) {
          finish(`/signup?error=${encodeURIComponent(LINK_UNUSABLE_MESSAGE)}&reason=link_unusable`);
        } else {
          finish(`/login?error=${encodeURIComponent(error.message || "Could not authenticate session. Please try again.")}`);
        }
        return;
      }

      // 2. PKCE code exchange
      if (code) {
        const { data, error } = await supabase.auth.exchangeCodeForSession(code);
        if (cancelled || resolved) return;
        if (!error) {
          finishSignedIn(data?.session?.user?.id);
          return;
        }
        // The client may already have exchanged this single-use code itself (detectSessionInUrl); then the
        // second exchange fails although the user is signed in.
        const {
          data: { session: existing },
        } = await supabase.auth.getSession();
        if (cancelled || resolved) return;
        if (existing) {
          finishSignedIn(existing.user?.id);
          return;
        }
        console.error("[Auth Callback] exchangeCodeForSession error:", error.message || error);
        if (isVerifierMissing(error)) {
          // Confirmation link opened without the initiating browser's verifier (different
          // browser, or an older email after a resend): recover on /signup where resend lives.
          finish(`/signup?error=${encodeURIComponent(LINK_UNUSABLE_MESSAGE)}&reason=link_unusable`);
        } else {
          const safeErrorMessage = error.message || "Could not authenticate session. Please try again.";
          finish(`/login?error=${encodeURIComponent(safeErrorMessage)}`);
        }
        return;
      }

      // 3. Check existing active session
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (cancelled || resolved) return;
      if (session) {
        finishSignedIn(session.user?.id);
        return;
      }

      // 4. If window has hash (e.g. #access_token=... from magic link), give it 1.5 seconds to complete
      if (typeof window !== "undefined" && window.location.hash.includes("access_token")) {
        if (cancelled || resolved) return;
        hashTimeoutId = setTimeout(() => {
          if (cancelled || resolved) return;
          supabase.auth
            .getSession()
            .then(({ data }: any) => {
              if (cancelled || resolved) return;
              const hashSession = data?.session;
              if (hashSession) {
                finishSignedIn(hashSession.user?.id);
              } else {
                finish(`/login?error=${encodeURIComponent("Could not complete sign-in. Please try again.")}`);
              }
            })
            .catch(onUnexpected);
        }, 1500);
        return;
      }

      // Fallback
      if (cancelled || resolved) return;
      fallbackTimeoutId = setTimeout(() => {
        if (!cancelled && !resolved) {
          finish(`/login?error=${encodeURIComponent("Could not authenticate session. Please try again.")}`);
        }
      }, 1000);
    };

    function onUnexpected(err: unknown) {
      console.error("[Auth Callback] sign-in did not complete:", err instanceof Error ? err.message : err);
      if (cancelled || navigated || signedIn) return; // a signed-in user is still routed by the deadline
      // Not the error state: an unexpected throw is a failed attempt, and the reader can make another one.
      backToLogin();
    }

    handleAuth().catch(onUnexpected);

    return () => {
      cancelled = true;
      resolved = true;
      clearTimeout(deadlineId);
      if (hashTimeoutId !== null) clearTimeout(hashTimeoutId);
      if (fallbackTimeoutId !== null) clearTimeout(fallbackTimeoutId);
      if (deferTimeoutId !== null) clearTimeout(deferTimeoutId);
      subscription.unsubscribe();
    };
  }, []);

  // The sign-in hand-off is a full load screen, not a small card on a grey page (owner, 14 Dec, verbatim:
  // "After signin - load screen"). A failure keeps the card, because that card carries the way back.
  if (!failed) {
    return (
      <div data-testid="auth-callback-container" className="min-h-screen bg-white dark:bg-zinc-950">
        <AppLoadScreen
          label="Signing you in to Career Monke…"
          detail="Verifying your secure credentials. This only takes a moment."
          testId="auth-callback-loading"
        />
      </div>
    );
  }

  return (
    <div
      data-testid="auth-callback-container"
      className="min-h-screen bg-surface-subtle flex flex-col items-center justify-between p-6 text-ink font-sans"
    >
      <div />
      <Card
        variant="surface"
        className="w-full max-w-sm p-8 text-center space-y-4 shadow-tk-sm border border-line"
      >
        <div className="flex items-center justify-center mx-auto">
          <BrandIcon variant="full" height={40} className="h-10 w-auto" priority />
        </div>
        <div className="space-y-3" role="alert" data-testid="auth-callback-error">
          <h1 className="text-tk-body font-bold text-ink">We couldn&apos;t sign you in</h1>
          <p className="text-tk-caption text-ink-muted">
            The sign-in link may have expired or was opened in a different browser. Please try again.
          </p>
          <a href="/login" className={buttonClasses({ variant: "primary", fullWidth: true })}>
            Back to sign in
          </a>
        </div>
      </Card>
      <footer className="py-2 text-center text-xs text-ink-subtle">
        © 2026 Olive Ridley Media Private Limited. All rights reserved.
      </footer>
    </div>
  );
}
