/**
 * The single auto-renew consent decision for the monthly checkout.
 *
 * Owner-facing risk this file exists for: monthly is the only plan that opens a Razorpay subscription, so it is the
 * only one where the reader is authorising a recurring charge. That authorisation used to be enforced in two places
 * written independently - the plan button's `disabled` prop and an early return inside `handleBuyPlan` - which is how
 * two-path divergences start. Both now read this one function, so a change to the rule cannot leave one door open.
 *
 * It also makes the rule testable. React decides whether to deliver a click from the fiber's props, not from the DOM
 * property, so a test cannot reach the handler while the button renders disabled: before this, deleting the handler's
 * guard changed no test result at all (probe, 20 Dec: the handler never ran with the guard removed).
 */

export interface AutoRenewCheckoutInput {
  /** Plan the reader is buying. */
  planCode: string;
  /** Whether monthly auto-renew (Razorpay Subscriptions) is switched on for this deployment. */
  isAutoRenewEnabled: boolean;
  /** Whether a claimed offer or promo code is pricing this checkout. An offer takes the first period only. */
  hasOffer: boolean;
  /** Whether the reader has ticked the auto-renew authorisation box. */
  consent: boolean;
}

/** True when this checkout needs the authorisation box ticked before it may start. */
export function needsAutoRenewConsent({
  planCode,
  isAutoRenewEnabled,
  hasOffer,
}: Pick<AutoRenewCheckoutInput, "planCode" | "isAutoRenewEnabled" | "hasOffer">): boolean {
  return planCode === "monthly" && isAutoRenewEnabled && !hasOffer;
}

/**
 * True when this checkout may start. The plan button's disabled prop is `!mayStartAutoRenewCheckout(...)` and
 * `handleBuyPlan` returns early on the same call, so the visible door and the hidden guard cannot disagree.
 */
export function mayStartAutoRenewCheckout(input: AutoRenewCheckoutInput): boolean {
  return !needsAutoRenewConsent(input) || input.consent;
}
