/**
 * Matches setup comes before payment - DISABLED as a gate on 28 Dec 2026.
 *
 * Owner, 28 Dec 2026: "onboarding shouldn't be before payment". The middleware gate that used this module to divert a
 * signed-in, not-yet-onboarded reader from /pricing to /onboarding was removed that day, so the funnel runs payment
 * then onboarding again. setupArrivalSearch left the /onboarding handler on 31 Dec 2026 for the same reason (two
 * accounts finished setup unpaid). Nothing here calls into the request path any more; the module is kept because it holds the
 * reasoning for the 27 Dec order and the owner has changed this order twice in two days.
 *
 * Re-wiring it means editing src/middleware.ts back, and src/lib/auth/__tests__/pricingNotDivertedToSetup.test.ts is
 * written to fail the moment that happens. Do not do it without the owner's word.
 *
 * Matches setup comes before payment.
 *
 * Owner, 27 Dec 2026 (app chat, 07:24): "Matches setup pehele" - a new signup finishes the matches setup and only
 * then reaches the payment screen. The funnel ran the other way round from 16 Dec ("signup ke baad payment karna
 * uske baad hi onboarding and resume"), which is why the paywall sat in front of setup on every entry.
 *
 * What moved is the ORDER of the two steps. The wording of either step, the paywall itself, the guest plans page and
 * the demo's own five cards are all unchanged, and so is the reader's ability to leave the demo and look around
 * without paying (owner, 21 Dec).
 *
 * The decision lives here, as data in and a destination out, so the two halves of it can be exercised without a
 * database: the gate that turns a signed-in Free reader away from the plans, and the arrival that hands that reader
 * on to the plans once setup is done.
 */

/** The three answers the onboarding read can give. "unknown" is a read that failed, and never blocks. */
export type SetupState = "completed" | "incomplete" | "unknown";

/**
 * What the entitlement read answered. "unknown" is a read that failed. "unconfigured" is a deploy with no billing
 * client at all: the read never ran, so nothing about this account's payment state is known.
 */
export type PlanState = "paid" | "unpaid" | "unknown" | "unconfigured";

/**
 * True when this signed-in account still has setup to do AND has not paid: the one state in which the plans page is
 * the wrong screen. A finished account is grandfathered, a paid one is renewing, and a setup read that failed fails
 * open - sending a paying reader to setup because a read timed out is worse than showing the plans a moment early.
 */
export function setupComesFirst(state: SetupState, plan: PlanState): boolean {
  if (state !== "incomplete") return false;
  // "unconfigured" counts as unpaid here, and that is a decision rather than a widening of the type to make this
  // compile. This gate asks whether setup has happened; it is not a second place that decides payment state. A
  // reader whose billing cannot be read at all has not paid, and letting them past as "unknown" would walk them onto
  // a payment page that cannot work - the worst of both. The plans page already owns what to say in that state, and
  // it says it after setup, which is where this funnel puts it.
  return plan === "unpaid" || plan === "unconfigured";
}

/** True when this destination is the plans page itself, query included. */
export function isPricingDestination(destination: string): boolean {
  return /^\/pricing(?:[?#]|$)/.test(destination);
}

/**
 * The setup screen, carrying the plans page as its own `next` so Finish hands the reader straight to payment.
 *
 * `search` is the plans page's own query (with or without the leading "?"): a demo exit carries `demo=1`, a locked
 * job carries `next=<job>`, and both have to survive the detour or the reader pays and lands somewhere they never
 * asked for.
 */
export function setupHrefForPricing(search = ""): string {
  const query = !search ? "" : search.startsWith("?") ? search : `?${search}`;
  return `/onboarding?next=${encodeURIComponent(`/pricing${query}`)}`;
}

/**
 * The setup arrival's query string, with payment queued behind it.
 *
 * A reader who reaches setup without a plans destination in hand - a direct visit, a sign-in hop, a demo exit - is
 * given one, and every other parameter on the arrival (`step`, `requireResume`) is left exactly as it was. An arrival
 * that already points at the plans page is returned unchanged, which is what keeps this from nesting: onboarding,
 * then pricing, then the plans page, never onboarding inside pricing inside onboarding.
 */
export function setupArrivalSearch(search: string, fallback = "/jobs"): string {
  const params = new URLSearchParams(search);
  const current = params.get("next") || fallback;
  if (isPricingDestination(current)) return params.toString();
  params.set("next", `/pricing?next=${encodeURIComponent(current)}`);
  return params.toString();
}
