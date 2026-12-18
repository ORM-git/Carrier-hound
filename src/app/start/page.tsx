"use client";

/**
 * The sign-in branch: what a signed-in reader sees when their signup is not finished yet.
 *
 * Owner, 16 Dec 2026 (app chat): "agar koi landing page me sign in he usko signin me check karna ki sign up he kii
 * nhi agar he to thk he agar nhi kiya to usko sign up and view demo ka dono ka option dena" - when someone signs in,
 * check whether they have finished signing up. If they have, they go straight in (the middleware already sends a
 * finished account to /jobs, and this page re-checks rather than trusting the caller). If they have not, they get
 * both options, side by side, neither hidden and neither preselected:
 *
 *   Sign up     continue the signup they started: payment comes next, then onboarding and the resume.
 *   View demo   open the demo, which runs before payment now, with the placeholder score.
 *
 * The destination travels. /start is reached with the reader's own next= - the middleware puts it there - and every
 * branch carries it on: the login door, onboarding after payment, and the Sign up button. A reader gated on /settings
 * comes back to /settings, not to the feed.
 */

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { getProAccessStatus } from "@/lib/billing/subscription";
import { consumeJustSignedUp } from "@/lib/auth/justSignedUp";
import AppLoadScreen from "@/components/auth/AppLoadScreen";

type Phase = "checking" | "choose" | "complete";

/**
 * True when the reader is on their way to the Jobs path - the feed itself or a job under it.
 *
 * Owner, 18 Dec 2026: this chooser is not for that reader. A signed-in visitor who lands on Jobs goes straight to the
 * feed; the chooser stays exactly as it is for every other destination, which is why this is a check on the path and
 * not a change to the page.
 */
function isJobsPath(path: string): boolean {
  return path === "/jobs" || path.startsWith("/jobs?") || path.startsWith("/jobs/");
}

/** A same-site absolute path, validated the way every other return path in the app validates one. */
function safeReturnPath(raw: string | null): string {
  const requested = raw || "";
  if (!requested.startsWith("/") || requested.startsWith("//") || requested.includes("\\")) return "/jobs";
  return requested;
}

export default function StartPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("checking");
  // Where the reader was actually going. Held in state because both the effect's redirects and the Sign up button
  // need it, and the button renders outside the effect.
  const [nextPath, setNextPath] = useState("/jobs");
  // Read-and-clear on the first render, before the effect decides anything: the callback's marker must not survive
  // whatever this page concludes, or the next door arrival in this tab would silently skip the chooser.
  const [justSignedUp] = useState(() => consumeJustSignedUp());

  useEffect(() => {
    let cancelled = false;
    const returnTo = safeReturnPath(new URLSearchParams(window.location.search).get("next"));
    setNextPath(returnTo);
    (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        if (!token) {
          // No session: the login door is the only place to be, and it carries where this reader was actually going
          // rather than a hardcoded /jobs.
          router.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
          return;
        }
        const res = await fetch("/api/account/status", { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) {
          // A read that failed is not evidence about the reader: show the choice rather than deciding for them - except
          // on the Jobs path, where the chooser is not shown at all. There the feed's own gate decides, which is the
          // same gate a reader who never passed through this page meets.
          if (!cancelled) {
            if (isJobsPath(returnTo)) {
              setPhase("complete");
              router.replace(returnTo);
            } else {
              setPhase("choose");
            }
          }
          return;
        }
        const status = await res.json();
        if (status?.deletionPending) {
          router.replace("/settings?tab=privacy&state=deletion_pending");
          return;
        }
        if (cancelled) return;
        if (status?.onboardingCompleted) {
          setPhase("complete");
          router.replace("/jobs");
          return;
        }
        // Payment comes before onboarding now (owner, 16 Dec 2026), so an account that has already paid is not being
        // asked to choose anything - it is halfway through the signup it started, and the next step is the resume.
        // Asking it to "Sign up" again would send a paying reader back to the pricing page they just left. The
        // destination travels on, so they finish where they were going.
        const plan = await getProAccessStatus();
        if (cancelled) return;
        if (plan?.isPro) {
          setPhase("complete");
          router.replace(`/onboarding?next=${encodeURIComponent(returnTo)}`);
          return;
        }
        // A reader who just finished signup at /auth/callback has already answered the question this page asks, so they
        // continue to the same destination the Sign up button would give them. A reader arriving from a door (a landing
        // CTA, the login page, a gated page) has not, and gets both options below.
        //
        // Owner, 17 Dec 2026: this used to be "this browser has ever opened the demo", which swallowed the choice for a
        // returning reader who had looked at the demo days ago - the reader the sign-in rule is about. The demo itself
        // sets no condition here: choosing View demo again is the reader's call and the demo handles a return visit.
        if (justSignedUp) {
          setPhase("complete");
          router.replace(`/pricing?next=${encodeURIComponent(`/onboarding?next=${encodeURIComponent(returnTo)}`)}`);
          return;
        }
        // Owner, 18 Dec 2026: a signed-in reader heading for Jobs does not get the chooser - but only once their
        // funnel is settled. This sits AFTER the just-signed-up branch on purpose: a brand-new signup whose
        // destination is Jobs still goes pricing, then onboarding, then Jobs. Putting it earlier sent that reader
        // straight to the feed, unpaid and un-onboarded, which is the conversion path rather than a popup.
        if (isJobsPath(returnTo)) {
          setPhase("complete");
          router.replace(returnTo);
          return;
        }
        setPhase("choose");
      } catch {
        if (!cancelled) {
          if (isJobsPath(returnTo)) {
            setPhase("complete");
            router.replace(returnTo);
          } else {
            setPhase("choose");
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [router, justSignedUp]);

  // Owner, 17 Dec 2026: this page used to paint the chooser - "Your signup is not finished yet" and both buttons -
  // while /api/account/status was still in flight, so a reader whose signup IS finished read a sentence that was false
  // about them for as long as that read took. The checking phase now shows the same neutral load screen /login,
  // /auth/callback and /onboarding hand off with, and the chooser is only rendered for a reader who is actually being
  // asked (phase "choose"). The label asserts nothing about the reader on purpose.
  // One shell for both in-flight states. "complete" means this page already knows where the reader is going and the
  // destination has not painted yet: returning null there left a blank screen for as long as that navigation took
  // (about two seconds on the live build, measured 17 Dec 2026), which is worse than the false copy it replaced.
  // The label is the same one, and it asserts nothing about the reader in either state.
  const inFlight = <AppLoadScreen label="One moment" detail="Checking where you left off." />;
  if (phase === "checking") return inFlight;
  if (phase === "complete") return inFlight;

  // Payment, then onboarding, then wherever the reader was going. Built from the same nextPath the effect validated,
  // so the button and the paid branch cannot disagree about the destination.
  const signupHref = `/pricing?next=${encodeURIComponent(`/onboarding?next=${encodeURIComponent(nextPath)}`)}`;

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-sm space-y-4 text-center">
        <h1 className="text-lg font-bold text-zinc-900">How do you want to start?</h1>
        <p className="text-sm leading-relaxed text-zinc-600">
          Your signup is not finished yet. Continue it, or look around the demo first.
        </p>
        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            data-testid="start-signup"
            onClick={() => router.push(signupHref)}
            className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
          >
            Sign up
          </button>
          <button
            type="button"
            data-testid="start-demo"
            onClick={() => router.push("/demo")}
            className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition"
          >
            View demo
          </button>
        </div>
      </div>
    </div>
  );
}
