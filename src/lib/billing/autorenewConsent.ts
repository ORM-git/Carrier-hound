/**
 * The single auto-renew consent decision for a subscription checkout.
 *
 * Owner-facing risk this file exists for: a plan that opens a Razorpay subscription is a plan where the reader is
 * authorising a recurring charge. Since 30 Dec 2026 all three plans renew, so all three open a subscription when the
 * flag is on and all three need the box. That authorisation used to be enforced in two places
 * written independently - the plan button's `disabled` prop and an early return inside `handleBuyPlan` - which is how
 * two-path divergences start. Both now read this one function, so a change to the rule cannot leave one door open.
 *
 * It also makes the rule testable. React decides whether to deliver a click from the fiber's props, not from the DOM
 * property, so a test cannot reach the handler while the button renders disabled: before this, deleting the handler's
 * guard changed no test result at all (probe, 20 Dec: the handler never ran with the guard removed).
 */

export interface AutoRenewCheckoutInput {
  /** Plan the reader is buying. Carried for the caller's own labelling; the rule is the same for every plan. */
  planCode: string;
  /** Whether monthly auto-renew (Razorpay Subscriptions) is switched on for this deployment. */
  isAutoRenewEnabled: boolean;
  /** Whether a claimed offer or promo code is pricing this checkout. An offer takes the first period only. */
  hasOffer: boolean;
  /** Whether a typed promo code is pricing this checkout. A promo code is a one-time order, like the wheel offer. */
  hasPromoCode: boolean;
  /** Whether the reader has ticked the auto-renew authorisation box. */
  consent: boolean;
}

/** True when this checkout needs the authorisation box ticked before it may start. */
/**
 * Whether this checkout opens a Razorpay subscription - the ROUTING question, separate from the consent one.
 *
 * It is a separate function because on 30 Dec 2026 the two were the same expression and one change to the consent
 * rule silently moved the money path: `needsAutoRenewConsent` was used as the branch in `handleBuyPlan`, so widening
 * it made the one-time order path unreachable from /pricing and dropped promo codes with it. A reader holding a wheel
 * offer now buys a SUBSCRIPTION on the discounted plan (owner, 30 Dec 2026), so the routing and the consent rule agree
 * for them; a typed promo code is still a one-time order and must keep saying so.
 */
export function usesSubscriptionPath({
  isAutoRenewEnabled,
  hasPromoCode,
}: // `hasOffer` stays in the accepted type so a caller can pass the whole consent input, and it is deliberately not
// read: a wheel offer no longer changes the answer, and leaving it in the signature is what makes that visible at every
// call site instead of silently dropping a field someone still passes.
Pick<AutoRenewCheckoutInput, "isAutoRenewEnabled" | "hasOffer" | "hasPromoCode">): boolean {
  // A wheel offer no longer leaves the subscription path (owner, 30 Dec 2026): "no one-time, from the start it is a
  // subscription" - a wheel buyer subscribes to the discounted plan, and every renewal is charged that amount. A
  // typed promo code is still a one-time order, and nothing here changes that.
  return isAutoRenewEnabled && !hasPromoCode;
}

/**
 * True when this checkout needs the authorisation box ticked before it may start: exactly when it takes the
 * subscription path. Derived from `usesSubscriptionPath` rather than restated, so a change to the routing cannot
 * leave the box behind - but it is its own name because the two questions get asked for different reasons and the
 * next person to widen one should see the other.
 */
export function needsAutoRenewConsent(
  input: Pick<AutoRenewCheckoutInput, "isAutoRenewEnabled" | "hasOffer" | "hasPromoCode">
): boolean {
  return usesSubscriptionPath(input);
}

export function mayStartAutoRenewCheckout(input: AutoRenewCheckoutInput): boolean {
  return !needsAutoRenewConsent(input) || input.consent;
}
