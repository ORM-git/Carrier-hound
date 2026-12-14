"use client";

/**
 * The one extra step between "Sign up now" on the sign-in page and an account form.
 *
 * Owner, 14 Dec: a visitor who tries to sign up from the landing's sign-in gets one more choice first - see the demo,
 * or sign up. View Demo takes the same funnel a guest from "View jobs" takes; Sign up is the form that was already
 * there, unchanged.
 *
 * It is a step, not a wall: Escape, the close control and the backdrop all return the reader to the sign-in page they
 * were on, and nothing here writes state.
 */

import React, { useEffect, useRef } from "react";
import { X } from "lucide-react";

export interface SignupInterstitialProps {
  open: boolean;
  onClose: () => void;
  onViewDemo: () => void;
  onSignup: () => void;
}

export default function SignupInterstitial({ open, onClose, onViewDemo, onSignup }: SignupInterstitialProps) {
  const demoRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    demoRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4"
      data-testid="signup-interstitial-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        // The backdrop closes it, as the note at the top says. On a phone there is no Escape, and a 36px corner X is
        // not a way out on its own.
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="signup-interstitial-title"
        aria-describedby="signup-interstitial-body"
        data-testid="signup-interstitial"
        // The sheet sits on the bottom edge on a phone, so the last button has to clear the home indicator.
        className="w-full max-w-md rounded-t-2xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] shadow-xl sm:rounded-2xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="signup-interstitial-title" className="text-[18px] font-bold text-[#0F172A]">
            Try the demo first?
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-1 -mt-1 flex h-9 w-9 items-center justify-center rounded-full text-[#64748B] hover:bg-[#F1F5F9]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <p id="signup-interstitial-body" className="mt-2 text-[14px] leading-6 text-[#475569]">
          Walk through the job feed with a guided tour, or create your account now.
        </p>

        <div className="mt-5 flex flex-col gap-2">
          <button
            ref={demoRef}
            type="button"
            onClick={onViewDemo}
            data-testid="signup-interstitial-demo"
            className="flex min-h-[48px] w-full items-center justify-center rounded-full bg-[#1C41BA] px-5 text-[15px] font-semibold text-white hover:bg-[#16339A] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C41BA]"
          >
            View demo
          </button>
          <button
            type="button"
            onClick={onSignup}
            data-testid="signup-interstitial-signup"
            className="flex min-h-[48px] w-full items-center justify-center rounded-full border border-[#E2E8F0] bg-white px-5 text-[15px] font-semibold text-[#0F172A] hover:bg-[#F8FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C41BA]"
          >
            Sign up
          </button>
        </div>
      </div>
    </div>
  );
}
