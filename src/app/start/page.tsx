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

import { phCapture } from "@/lib/analytics/posthog";
import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { getProAccessStatus } from "@/lib/billing/subscription";
import { consumeJustSignedUp } from "@/lib/auth/justSignedUp";
import AppLoadScreen from "@/components/auth/AppLoadScreen";
import { isDemoEntryTarget } from "@/lib/demo/demoFunnel";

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

/**
 * How long the check may take before the reader is let through.
 *
 * Fifteen seconds, from a measurement rather than by analogy: four signed-in runs on a clean Mac cleared this screen in
 * 3 to 10 seconds cold, with /api/account/status answering 200 in about 2.3s. A deadline below that band would fire on
 * healthy traffic and send readers onward before the routing decision was ever made - which, with an onboarding branch,
 * means skipping onboarding on a page that was merely slow. A deadline that fires on healthy traffic is worse than no
 * deadline at all; this one only catches the case that never resolves.
 */
const START_DEADLINE_MS = 15000;

export default function StartPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("checking");
  // Where the reader was actually going. Held in state because both the effect's redirects and the Sign up button
  // need it, and the button renders outside the effect.
  const [nextPath, setNextPath] = useState("/jobs");
  // Read-and-clear on the first render, before the effect decides anything: the callback's marker must not survive
  // whatever this page concludes, or the next door arrival in this tab would silently skip the chooser.
  const [justSignedUp] = useState(() => consumeJustSignedUp());
  // Set when the deadline has sent the reader somewhere. A ref, not a closure variable: a late answer must lose to the
  // deadline even if the effect ran more than once, and a closure local only guards its own run.
  const settledRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const returnTo = safeReturnPath(new URLSearchParams(window.location.search).get("next"));
    setNextPath(returnTo);
    // Which await the deadline interrupted, so the next occurrence says where the time went rather than only that the
    // page was slow. "session" is the local read; the other two are network calls with no timeout of their own.
    let stage: "session" | "account-status" | "plan" = "session";
    // Once the deadline has fired the reader has been sent somewhere. A late answer must not redirect them again or
    // set state on a tree that has navigated - the timeout wins, not the race.
    const go = (path: string) => {
      if (cancelled || settledRef.current) return;
      router.replace(path);
    };
    const chain = (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getSession();
        const token = data?.session?.access_token;
        if (!token) {
          // No session: the login door is the only place to be, and it carries where this reader was actually going
          // rather than a hardcoded /jobs.
          go(`/login?returnTo=${encodeURIComponent(returnTo)}`);
          return;
        }
        stage = "account-status";
        const res = await fetch("/api/account/status", { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) {
          // A read that failed is not evidence about the reader: show the choice rather than deciding for them - except
          // on the Jobs path, where the chooser is not shown at all. There the feed's own gate decides, which is the
          // same gate a reader who never passed through this page meets.
          if (!cancelled) {
            if (isJobsPath(returnTo)) {
              if (!settledRef.current) setPhase("complete");
              go(returnTo);
            } else if (!settledRef.current) {
              setPhase("choose");
            }
          }
          return;
        }
        const status = await res.json();
        if (status?.deletionPending) {
          go("/settings?tab=privacy&state=deletion_pending");
          return;
        }
        if (cancelled) return;
        // The demo funnel ends at sign-up now (owner, 18 Dec): "sign up nhi hua he to sign up karake usko catagory
        // choose k liye bolna then dummy score ke sath jobs dikha dena". A reader who has just finished the demo's
        // sign-up goes straight to the marked category chooser - payment is offered later, not demanded on the way in.
        // Both halves are needed: the destination carries the demo's own marker, AND this tab has just come through
        // the callback. The second half is what keeps it from being replayed - an unpaid account that types the marked
        // URL into /start gets the ordinary gate below, so this is a one-shot exit from the funnel, not a way to skip
        // the paywall. A cold sign-up carries a plain destination and is untouched.
        if (justSignedUp && isDemoEntryTarget(returnTo)) {
          setPhase("complete");
          go(returnTo);
          return;
        }
        if (status?.onboardingCompleted) {
          setPhase("complete");
          go("/jobs");
          return;
        }
        // Payment comes before onboarding now (owner, 16 Dec 2026), so an account that has already paid is not being
        // asked to choose anything - it is halfway through the signup it started, and the next step is the resume.
        // Asking it to "Sign up" again would send a paying reader back to the pricing page they just left. The
        // destination travels on, so they finish where they were going.
        stage = "plan";
        // The user id is already in hand from the session above. getProAccessStatus(userId) skips its own auth reads
        // entirely when given one - it otherwise calls getSession and getUser again, two more round trips on a page
        // that is already the slowest step in every sign-in.
        const plan = await getProAccessStatus(data?.session?.user?.id);
        if (cancelled) return;
        if (plan?.isPro) {
          setPhase("complete");
          go(`/onboarding?next=${encodeURIComponent(returnTo)}`);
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
          go(`/pricing?next=${encodeURIComponent(`/onboarding?next=${encodeURIComponent(returnTo)}`)}`);
          return;
        }
        // Owner, 18 Dec 2026: a signed-in reader heading for Jobs does not get the chooser - but only once their
        // funnel is settled. This sits AFTER the just-signed-up branch on purpose: a brand-new signup whose
        // destination is Jobs still goes pricing, then onboarding, then Jobs. Putting it earlier sent that reader
        // straight to the feed, unpaid and un-onboarded, which is the conversion path rather than a popup.
        if (isJobsPath(returnTo)) {
          setPhase("complete");
          go(returnTo);
          return;
        }
        if (!settledRef.current) setPhase("choose");
      } catch {
        if (!cancelled && !settledRef.current) {
          if (isJobsPath(returnTo)) {
            setPhase("complete");
            router.replace(returnTo);
          } else {
            setPhase("choose");
          }
        }
      }
    })();

    // The deadline under the whole chain. A promise that never settles never rejects, so the catch above cannot help a
    // hung request: without this the reader stays on "Checking where you left off" forever, which is what a paying
    // reader reported on 18 Dec. The fallback is the same one the !res.ok branch uses.
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      deadlineTimer = setTimeout(() => resolve("timeout"), START_DEADLINE_MS);
    });
    chain.then(() => {}).catch(() => {});
    // One loop guard. If this page has already handed the reader on once and they are back here within the same tab,
    // the destination is bouncing them back - a stale session that /jobs rejects and /login accepts would otherwise
    // cycle through /start every fifteen seconds. The second time, go to the login door instead of the destination.
    //
    // The marker is one-way for the tab's lifetime: nothing clears it on a successful pass, so a tab that timed out
    // once sends every later timeout to the login door rather than the destination. That is deliberate - the bias is
    // toward breaking a loop, and a reader who has to sign in again is better off than one who cycles. Do not
    // "fix" this into a reset on success; that is how the loop comes back.
    const DEADLINE_MARK = "cm_start_deadline_hit";
    deadline.then((outcome) => {
      if (outcome !== "timeout" || cancelled || settledRef.current) return;
      settledRef.current = true;
      let secondPass = false;
      try {
        secondPass = window.sessionStorage.getItem(DEADLINE_MARK) === "1";
        window.sessionStorage.setItem(DEADLINE_MARK, "1");
      } catch {
        // No storage: fall through with the ordinary destination. A loop is worse than a slow page, but an
        // unreadable storage is not a reason to refuse to route the reader at all. This is the branch a future edit
        // is most likely to invert into a refusal - "we cannot prove it is not a loop, so do not route" - which would
        // trap exactly the reader the deadline exists to release. A test makes storage throw to hold it.
      }
      if (secondPass) {
        console.warn(`[Start] second deadline in this tab at stage "${stage}"; sending to the login door instead of the destination`);
        router.replace(`/login?returnTo=${encodeURIComponent(returnTo)}`);
        return;
      }
      // The console line above is the only other record of this, and nothing collects console.warn - the global
      // reporter listens to `error` and `unhandledrejection`. So the deadline firing was unmeasurable, and the stage it
      // names is the whole point: "the page hung" is not actionable, "the account-status read hung" is. One capture,
      // stage only - no duration, no ids, no destination, because a destination can carry a job id. phCapture is
      // consent-gated at the source, so this cannot fire for a reader who has not accepted.
      phCapture("start_deadline_exceeded", { stage });
      console.warn(`[Start] check exceeded ${START_DEADLINE_MS}ms at stage "${stage}"; sending the reader on`);
      if (isJobsPath(returnTo)) {
        setPhase("complete");
        router.replace(returnTo);
      } else {
        setPhase("choose");
      }
    });
    return () => {
      cancelled = true;
      if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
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
