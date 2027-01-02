"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { awaitWithBound, hardNavigate, TERMINAL_BOUND_MS } from "@/lib/navigation/hardNavigate";
import { createClient } from "@/lib/supabase/client";
import { getValidReturnUrl } from "@/lib/auth/returnTo";
import { needsTermsAcceptance } from "@/lib/auth/terms";
import { postTermsAcceptance } from "@/lib/auth/termsGate";
import { markIntentionalSignOut } from "@/lib/auth/sessionLoss";
import { onboardingRedirectFor, resolvePostAuthDestination } from "@/lib/auth/onboarding";
import "@/styles/sora-local.css";
import "@/styles/auth-sheet.css";
import { Loader2, AlertCircle } from "lucide-react";

const TERMS_REQUIRED_MESSAGE = "Please tick the box to confirm you have read the Terms & Conditions and Privacy Policy.";

/**
 * Shown to a new account (created on or after the cutover) that has not accepted the Terms, for example a first
 * Google sign-in that did not start from the signup checkbox. Accepting records it with the user's own token and
 * continues to the normal destination. Declining signs the user out and keeps the account row.
 */
export default function AcceptTermsPage() {
  const router = useRouter();
  const [next, setNext] = useState("/jobs");
  const [checking, setChecking] = useState(true);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  /* The gate's exit, and a terminal one: the reader has accepted and has nothing left to do. The read is bounded and
     the exit replaces the document, so neither a stalled answer nor a stalled route can hold them on the gate. */
  const goOn = async (supabase: any, userId: string | null | undefined, dest: string) => {
    const target = await awaitWithBound(
      resolvePostAuthDestination(supabase, userId, dest),
      TERMINAL_BOUND_MS,
      "Post-acceptance destination"
    ).catch(() => onboardingRedirectFor(dest));
    hardNavigate(target);
  };

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams(window.location.search);
    const dest = getValidReturnUrl(params.get("returnTo") || params.get("next"), "/jobs");
    setNext(dest);
    (async () => {
      const supabase = createClient();
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const session = data?.session;
      if (!session) {
        router.replace(`/login?next=${encodeURIComponent(dest)}`);
        return;
      }
      if (!needsTermsAcceptance(session.user)) {
        await goOn(supabase, session.user?.id, dest);
        return;
      }
      setChecking(false);
    })().catch(() => {
      if (!cancelled) router.replace("/login");
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAccept = async () => {
    if (!accepted) {
      setError(TERMS_REQUIRED_MESSAGE);
      return;
    }
    setBusy(true);
    setError("");
    const supabase = createClient();
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token;
    if (!token) {
      router.replace(`/login?next=${encodeURIComponent(next)}`);
      return;
    }
    if (!(await postTermsAcceptance(token))) {
      setError("We could not save that. Please try again.");
      setBusy(false);
      return;
    }
    await goOn(supabase, data?.session?.user?.id, next);
  };

  const handleDecline = async () => {
    setBusy(true);
    try {
      /* The reader chose this, so the sign-in page must not report a lost session (row 300). Same announcement
         signOutUser makes, and it has to come before the sign-out: the SIGNED_OUT listener reads it. */
      markIntentionalSignOut();
      await createClient().auth.signOut();
    } catch {}
    router.replace("/login");
  };

  return (
    /* A bare gate, the way /login and /signup already render: the card on the page background and nothing else. The
       app header used to sit above it, which made this the one account screen that opened with the whole site's
       navigation around a single checkbox. No nav, no sidebar, no footer - just the card. */
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col font-sans">
      <main className="flex-1 flex items-center justify-center px-4 py-8">
        <div
          data-testid="accept-terms-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="accept-terms-title"
          className="cm-auth w-full max-w-[420px] bg-white rounded-[24px] pt-9 px-6 pb-7"
        >
          <h1 id="accept-terms-title" className="au-h">One last step</h1>
          {checking ? (
            <div className="flex justify-center py-6" aria-live="polite">
              <Loader2 className="w-5 h-5 animate-spin text-[#2563EB]" />
            </div>
          ) : (
            <div className="au-f">
              {error && (
                <div
                  data-testid="auth-error-banner"
                  role="alert"
                  className="bg-[#FEF2F2] border border-[#FECACA] rounded-[8px] p-3 flex items-start gap-2.5 text-[14px] text-[#B91C1C]"
                >
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-[#DC2626]" />
                  <span className="leading-snug">{error}</span>
                </div>
              )}
              <p className="text-[14px] text-[#4B5563] text-center">
                To finish creating your account, please confirm the terms below.
              </p>
              <label className="au-chk" htmlFor="accept-terms">
                <input
                  id="accept-terms"
                  data-testid="accept-terms-checkbox"
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => {
                    setAccepted(e.target.checked);
                    if (error) setError("");
                  }}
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
              <button type="button" onClick={handleAccept} disabled={busy || !accepted} className="au-go" data-testid="accept-terms-continue">
                {busy ? <Loader2 className="w-4 h-4 animate-spin text-white" /> : <span>Continue</span>}
              </button>
              <button
                type="button"
                onClick={handleDecline}
                disabled={busy}
                data-testid="accept-terms-decline"
                className="min-h-[44px] text-[13px] text-[#4B5563] hover:underline cursor-pointer"
              >
                Decline and sign out
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
