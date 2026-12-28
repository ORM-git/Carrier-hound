/**
 * Composing the signup funnel's `next` chain without nesting it.
 *
 * The funnel is a sequence of steps that each carry the reader's destination forward: /start -> /onboarding ->
 * /pricing -> the destination. Each step appends itself to `next`, which is right the first time and wrong the
 * second: a destination that already IS the step gets wrapped again, so the chain grows by one level per pass.
 *
 * Owner, 19 Dec 2026, live walk on a brand-new account: the Sign up button produced
 * /pricing?next=%2Fonboarding%3Fnext%3D%252Fonboarding%253Fnext%253D%25252Fjobs - the same two steps, three levels
 * deep. It still works at three. It will not survive many more rounds, and every level is a percent-encoding pass that
 * makes the URL unreadable in a log when something does go wrong.
 *
 * The rule, from main: if the destination already contains the step you are about to add, do not add it again. These
 * two helpers are that rule, in one place, so a new call site cannot reintroduce the nesting by composing by hand.
 */

import { categoryStepHref } from "@/lib/demo/demoFunnel";

/** The path part of a same-site destination, before any query string. */
function pathOf(destination: string): string {
  const query = destination.indexOf("?");
  return query === -1 ? destination : destination.slice(0, query);
}

/**
 * The destination with the onboarding step in front of it, unless it already starts with onboarding.
 *
 * `/onboarding?next=/jobs` is returned unchanged, so composing twice is the same as composing once. Anything else is
 * wrapped once: `/settings` becomes `/onboarding?next=%2Fsettings`.
 */
export function withOnboardingStep(destination: string): string {
  const safe = destination || "/jobs";
  if (pathOf(safe) === "/onboarding") return safe;
  return `/onboarding?next=${encodeURIComponent(safe)}`;
}

/** The destination with the payment step in front of it, unless it already starts with pricing. */
export function withPricingStep(destination: string): string {
  const safe = destination || "/jobs";
  if (pathOf(safe) === "/pricing") return safe;
  return `/pricing?next=${encodeURIComponent(safe)}`;
}

/** Matches setup, then pricing, then the original destination, with neither step repeated. */
export function signupFunnelHref(destination: string): string {
  const safe = destination || "/jobs";
  if (pathOf(safe) !== "/onboarding") return withOnboardingStep(withPricingStep(safe));
  const params = new URLSearchParams(safe.slice("/onboarding".length));
  const next = params.get("next") || "/jobs";
  params.set("next", withPricingStep(next));
  return `/onboarding?${params.toString()}`;
}

/**
 * Where a Free reader goes the moment their signup is confirmed: the category step, before payment (owner, 18 Dec).
 *
 * A Jobs destination continues to the feed after the pick, where the open jobs come before the payment screen. So does
 * a signup that named no destination, which arrives here as a bare /onboarding. Any other destination continues to
 * matches setup and payment after the pick. A reader who asked for plans goes to setup first.
 */
export function freshSignupHref(destination: string): string {
  if (pathOf(destination) === "/pricing") return signupFunnelHref(destination);
  const target = pathOf(destination) === "/onboarding"
    ? new URLSearchParams(destination.slice("/onboarding".length)).get("next") || "/jobs"
    : destination || "/jobs";
  const isFeed = pathOf(target) === "/jobs" || target.startsWith("/jobs/");
  return categoryStepHref(isFeed ? target : signupFunnelHref(target));
}
