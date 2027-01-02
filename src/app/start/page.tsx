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
 *   See plans   matches setup, then plans, then the resume - the order signupFunnelHref builds. Every reader who reaches this chooser already
 *               has a confirmed account - the page only runs for a session - so the button names the step it takes
 *               instead of asking them to sign up again (live walk, 21 Dec 2026: a freshly confirmed reader was told
 *               "Your signup is not finished yet" and given a "Sign up" button that landed on Plans and pricing).
 *   View demo   open the demo, which runs before payment now, with the placeholder score.
 *
 * The destination travels. /start is reached with the reader's own next= - the middleware puts it there - and every
 * branch carries it on: the login door, the plan button, and the onboarding step the plan button leads into. A reader gated on /settings
 * comes back to /settings, not to the feed.
 */

import { freshSignupHref } from "@/lib/navigation/nextChain";
import { phCapture } from "@/lib/analytics/posthog";
import React, { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { AUTH_READ_TIMEOUT_MS, getProAccessStatus } from "@/lib/billing/subscription";
import type { ProAccessStatus } from "@/lib/billing/types";
import { consumeJustSignedUp } from "@/lib/auth/justSignedUp";
import AppLoadScreen from "@/components/auth/AppLoadScreen";
import { hardNavigate } from "@/lib/navigation/hardNavigate";
import { markOnboardingReplaced } from "@/lib/auth/onboardingReplaced";
import { isDemoEntryTarget } from "@/lib/demo/demoFunnel";
import { signupFunnelHref, withOnboardingStep } from "@/lib/navigation/nextChain";
import { rememberDemoReturn } from "@/lib/demo/demoFunnel";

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
  if (!requested.startsWith("/") || requested.startsWith("//") || requested.includes("\\"))
    return "/jobs";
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

/**
 * The plan read's own bound, so the chain decides instead of handing over to the deadline.
 *
 * Measured 18 Dec 2026 on his phone: three deadline firings in one session, every one of them at stage "plan" - the
 * subscriptions read never resolved, while /api/account/status had already answered. The read is a browser-side
 * Supabase call with its own 10s timeout and three attempts behind it, which is longer than the whole page's budget.
 * Six seconds - the same 5s bound the subscription module already puts on an auth read, plus one - keeps the worst
 * case (status ~2.3s + 6s) well inside the 15s deadline, so the page makes the routing decision rather than the
 * fallback making it for them.
 */
const PLAN_READ_TIMEOUT_MS = AUTH_READ_TIMEOUT_MS + 1000;

/**
 * Resolve to `fallback` when `p` has not settled inside `ms`. The pattern AUTH_READ_TIMEOUT_MS already uses, and the
 * same shape: the timer and the clear sit in one function scope with a try/finally, so the lifecycle guard can pair
 * them - a clear inside a `.finally()` callback is in a different scope and reads as a leaked timer.
 */
async function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  try {
    return await Promise.race([p.catch(() => fallback), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export default function StartPage() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("checking");
  // Where the reader was actually going. Held in state because both the effect's redirects and the plan button
  // need it, and the button renders outside the effect.
  const [nextPath, setNextPath] = useState("/jobs");
  // Read-and-clear on the first render, before the effect decides anything: the callback's marker must not survive
  // whatever this page concludes, or the next door arrival in this tab would silently skip the chooser.
  const [justSignedUp] = useState(() => consumeJustSignedUp());
  // Set when the deadline has taken over the screen. A ref, not a closure variable: a late answer must lose to the
  // deadline even if the effect ran more than once, and a closure local only guards its own run.
  const settledRef = useRef(false);
  /**
   * The page has made its decision: show the chooser, and stop the deadline from overruling it.
   *
   * Owner, 19 Dec 2026, from a live walk on a brand-new account: the chooser appeared, and about fifteen seconds later
   * the deadline card replaced it - "We couldn't finish checking your account". The chain had already settled; the
   * deadline only guards a chain that never settles, and settledRef is what says so. Every branch that shows the
   * chooser sets it here, so there is one place to read rather than four, and the deadline cannot fire on a reader who
   * is already being asked a question.
   *
   * For the next person adding a branch to this page: the bug was not a missing deadline, it was a branch that decided
   * something and did not say so. Every branch that NAVIGATES set settledRef; the ones that showed the chooser did
   * not, and the difference was invisible because both look like "we are done here". If your branch ends this page's
   * work - by navigating, or by asking the reader a question - set the flag, or call this function.
   */
  const settleToChooser = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    setPhase("choose");
  };
  // The deadline's screen. Rendered, not navigated to: see the deadline handler below.
  const [stalled, setStalled] = useState<{ kind: "slow" | "loop"; stage: string } | null>(null);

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
        // Row 514, 2 Jan 2027: the plan read starts here, beside the status read, and is still awaited where it always
        // was. The screen waited for the sum of the two, and neither needs the other's answer to start. Nothing reads
        // the plan before the status answer: a deletion, a finished account and the demo entry all decide first. The
        // catch is attached here because on those paths nobody awaits it, and an unawaited rejection would be an
        // unhandled error.
        let planRead: Promise<ProAccessStatus | null>;
        try {
          planRead = within(
            getProAccessStatus(data?.session?.user?.id),
            PLAN_READ_TIMEOUT_MS,
            null
          ).catch(() => null);
        } catch {
          planRead = Promise.resolve(null);
        }
        const res = await fetch("/api/account/status", {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) {
          // A read that failed is not evidence about the reader: show the choice rather than deciding for them - except
          // on the Jobs path, where the chooser is not shown at all. There the feed's own gate decides, which is the
          // same gate a reader who never passed through this page meets.
          if (!cancelled) {
            if (isJobsPath(returnTo)) {
              if (!settledRef.current) setPhase("complete");
              go(returnTo);
            } else {
              settleToChooser();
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
        // Owner, 19 Dec 2026 (app chat): "view job ke baad sign up ke baad catagory choose then view demo me 5 then
        // payment then onboarding". The marked demo entry IS the category step, and it sits before payment in the
        // chain now, so a reader heading there is handed straight on to it - the account step is behind them by
        // definition, because this page only runs for a session. The destination decides, not the one-shot signup
        // marker: the marker only says "this tab just came through the callback", and wrapping this destination into
        // the pricing chain (what the chooser's Sign up button does) would put payment before the category and the
        // demo, which is the order he reversed. A cold sign-up carries a plain destination and is untouched.
        if (isDemoEntryTarget(returnTo)) {
          setPhase("complete");
          go(returnTo);
          return;
        }
        if (status?.onboardingCompleted) {
          setPhase("complete");
          if (returnTo.split(/[?#]/)[0] === "/onboarding") markOnboardingReplaced();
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
        const plan = await planRead;
        if (cancelled) return;
        if (plan === null) {
          // The plan read did not answer inside its bound. That is not evidence about the reader, so it takes the same
          // decision a failed status read takes: the chooser, except on the Jobs path, where the feed's own gate
          // decides. Sending a paying reader to "Sign up" because a read was slow would be the page inventing an answer.
          phCapture("start_plan_read_timeout", {});
          if (isJobsPath(returnTo)) {
            // A hard navigation, not go(): the plan read timing out is the client already misbehaving, and the soft
            // navigation is the one that stranded him - router.replace does not commit until the RSC payload arrives,
            // so on the same stalled network it would hand the reader to the deadline at 15s anyway. This way his case
            // ends at ~6s with a document that is loading.
            settledRef.current = true;
            setPhase("complete");
            hardNavigate(returnTo);
          } else {
            settleToChooser();
          }
          return;
        }
        if (plan?.isPro) {
          setPhase("complete");
          go(withOnboardingStep(returnTo));
          return;
        }
        // A reader who just finished signup at /auth/callback has already answered the question this page asks, so they
        // continue to the category step, which comes before payment (owner, 18 Dec; row 178). A reader arriving from a door (a landing
        // CTA, the login page, a gated page) has not, and gets both options below.
        //
        // Owner, 17 Dec 2026: this used to be "this browser has ever opened the demo", which swallowed the choice for a
        // returning reader who had looked at the demo days ago - the reader the sign-in rule is about. The demo itself
        // sets no condition here: choosing View demo again is the reader's call and the demo handles a return visit.
        if (justSignedUp) {
          setPhase("complete");
          go(freshSignupHref(returnTo));
          return;
        }
        // Owner, 18 Dec 2026: a signed-in reader heading for Jobs does not get the chooser - but only once their
        // funnel is settled. This sits AFTER the just-signed-up branch on purpose: a brand-new signup whose
        // destination is Jobs picks a category first, even in a browser that holds an older pick.
        if (isJobsPath(returnTo)) {
          setPhase("complete");
          go(returnTo);
          return;
        }
        settleToChooser();
      } catch {
        if (!cancelled && !settledRef.current) {
          if (isJobsPath(returnTo)) {
            // Same rule as the plan-read timeout above: a thrown read is the client misbehaving, so the reader leaves
            // by a hard navigation rather than by one that may never commit.
            settledRef.current = true;
            setPhase("complete");
            hardNavigate(returnTo);
          } else {
            settleToChooser();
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
      // No navigation on this path, and that is the fix rather than a detail. router.replace only commits once the
      // destination's RSC payload arrives, so on a stalled network it does not fail and does not time out: it leaves
      // the reader on this page with no timer, no control and no way out. Measured 18 Dec 2026: three deadlines in one
      // session, no $pageleave, no $pageview and no new document for seven minutes. A rendered screen cannot dead-end -
      // it has a button, and the button replaces the document.
      if (secondPass) {
        console.warn(
          `[Start] second deadline in this tab at stage "${stage}"; offering the login door instead of the destination`
        );
        setStalled({ kind: "loop", stage });
        return;
      }
      // The console line above is the only other record of this, and nothing collects console.warn - the global
      // reporter listens to `error` and `unhandledrejection`. So the deadline firing was unmeasurable, and the stage it
      // names is the whole point: "the page hung" is not actionable, "the account-status read hung" is. One capture,
      // stage only - no duration, no ids, no destination, because a destination can carry a job id. phCapture is
      // consent-gated at the source, so this cannot fire for a reader who has not accepted.
      phCapture("start_deadline_exceeded", { stage });
      console.warn(
        `[Start] check exceeded ${START_DEADLINE_MS}ms at stage "${stage}"; offering a way on`
      );
      setStalled({ kind: "slow", stage });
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
  // The deadline's screen. It replaces the navigation the deadline used to attempt: a reader who is here can act, and
  // every way out of it is a hard navigation, because the soft one is exactly what left them stranded.
  if (stalled) {
    const signIn = `/login?returnTo=${encodeURIComponent(nextPath)}`;
    const leave = (url: string, action: "continue" | "signin") => {
      phCapture("start_fallback_action", { action, stage: stalled.stage });
      hardNavigate(url);
    };
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4">
        <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-sm space-y-4 text-center">
          <h1 className="text-lg font-bold text-zinc-900">
            {stalled.kind === "loop"
              ? "We couldn't confirm your account"
              : "This is taking longer than usual"}
          </h1>
          <p className="text-sm leading-relaxed text-zinc-600">
            {stalled.kind === "loop"
              ? "Your session may have expired. Sign in again and we'll pick up where you left off."
              : "We couldn't finish checking your account. You can carry on to where you were going, or sign in again."}
          </p>
          <div className="flex flex-col gap-2 pt-1">
            {stalled.kind === "loop" ? (
              <button
                type="button"
                data-testid="start-signin"
                onClick={() => leave(signIn, "signin")}
                className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
              >
                Sign in again
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="start-continue"
                  onClick={() => leave(nextPath, "continue")}
                  className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
                >
                  Continue
                </button>
                <button
                  type="button"
                  data-testid="start-signin"
                  onClick={() => leave(signIn, "signin")}
                  className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition"
                >
                  Sign in again
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }
  if (phase === "checking") return inFlight;
  if (phase === "complete") return inFlight;

  // Matches setup, then plans, then wherever the reader was going - the order signupFunnelHref builds. Built from the same nextPath the effect validated,
  // so the button and the paid branch cannot disagree about the destination.
  const signupHref = signupFunnelHref(nextPath);

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-sm space-y-4 text-center">
        <h1 className="text-lg font-bold text-zinc-900">How do you want to start?</h1>
        <p className="text-sm leading-relaxed text-zinc-600">
          Your account is ready. Set up your matches first, then pick a plan to unlock the full
          feed. Or look around the demo first, without one.
        </p>
        <div className="flex flex-col gap-2 pt-1">
          <button
            type="button"
            data-testid="start-signup"
            onClick={() => router.push(signupHref)}
            className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
          >
            See plans
          </button>
          <button
            type="button"
            data-testid="start-demo"
            onClick={() => {
              // The returnTo the reader arrived with survives the fork here: the demo keeps its own ending, and the
              // routes that leave the demo hand them back to the page they signed in for. A reader who arrived with
              // no destination carries "/jobs", which is the demo's ordinary ending, so nothing changes for them.
              rememberDemoReturn(nextPath);
              router.push("/demo");
            }}
            className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition"
          >
            View demo
          </button>
        </div>
      </div>
    </div>
  );
}
