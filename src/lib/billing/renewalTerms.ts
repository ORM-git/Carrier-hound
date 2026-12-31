import { formatPriceINR } from "@/config/plans";
import { getAutoRenewPlan } from "./autorenewPlans";
import type { UserSubscription } from "./types";

export interface RenewalTerms {
  /** "₹479", or null when the row does not say what the mandate charges. */
  price: string | null;
  /** "every 30 days", "every month": reads after a price and after "Renews". */
  cadence: string;
  maxCycles: number;
}

/**
 * What a live mandate charges and how often, for the screen that cancels it.
 *
 * One plan code has two Razorpay plans: the full price (₹799 every month) and the wheel's (₹479 every 30 days). The
 * code alone cannot say which one a reader is on, so the amount does: the grant stores the agreed amount on the
 * subscription row (20261229d). An amount that matches neither plan is a mandate from before a price change; it keeps
 * its own price and the full-price period, which has not changed.
 */
export function renewalTermsFor(
  subscription: Pick<UserSubscription, "planId" | "amount" | "currency"> | null | undefined
): RenewalTerms | null {
  const plan = getAutoRenewPlan(subscription?.planId);
  if (!subscription || !plan) return null;

  const isInr = !subscription.currency || subscription.currency === "INR";
  const amount = isInr && typeof subscription.amount === "number" && subscription.amount > 0 ? subscription.amount : null;
  const discounted = amount !== null && amount * 100 === plan.discountedAmountPaise;
  const period = discounted ? plan.discountedPeriod : plan.period;
  const interval = discounted ? plan.discountedInterval : plan.interval;
  const unit = { daily: "day", weekly: "week", monthly: "month" }[period];

  return {
    price: amount === null ? null : formatPriceINR(amount),
    cadence: interval === 1 ? `every ${unit}` : `every ${interval} ${unit}s`,
    maxCycles: plan.totalCount,
  };
}
