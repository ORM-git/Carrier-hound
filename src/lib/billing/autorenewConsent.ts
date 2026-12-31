/**
 * Whether a checkout opens a Razorpay subscription: the one routing question on /pricing.
 *
 * All three plans renew (owner, 30 Dec 2026), and a wheel buyer subscribes from the start, so every checkout takes this
 * path while the flag is on. A typed promo code is the exception: it is a one-time order.
 *
 * The page shows the authorisation sentence above Buy exactly when this is true, and pressing Buy is the consent. The
 * tick box is gone (owner, 31 Dec 2026). The server still refuses a subscription with no consent record.
 */
export function usesSubscriptionPath({
  isAutoRenewEnabled,
  hasPromoCode,
}: {
  /** Whether auto-renew (Razorpay Subscriptions) is switched on for this deployment. */
  isAutoRenewEnabled: boolean;
  /** Whether a typed promo code goes with this checkout. */
  hasPromoCode: boolean;
}): boolean {
  return isAutoRenewEnabled && !hasPromoCode;
}
