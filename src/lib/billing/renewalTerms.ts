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
 * Mandates started on the wheel's old monthly plan (30 and 31 Dec 2026) charge ₹479 every 30 days and go on doing so.
 * No new checkout uses that plan; this is only how the settings page names what those readers agreed to.
 */
const OLD_WHEEL_MONTHLY_INR = 479;

/**
 * What a live mandate charges and how often, for the screen that cancels it. The price is the agreed amount that the
 * grant stores on the subscription row (20261229d), so a mandate from before a price change keeps its own price.
 */
export function renewalTermsFor(
  subscription: Pick<UserSubscription, "planId" | "amount" | "currency"> | null | undefined
): RenewalTerms | null {
  const plan = getAutoRenewPlan(subscription?.planId);
  if (!subscription || !plan) return null;

  const isInr = !subscription.currency || subscription.currency === "INR";
  const amount = isInr && typeof subscription.amount === "number" && subscription.amount > 0 ? subscription.amount : null;
  const oldWheelMonthly = plan.planCode === "monthly" && amount === OLD_WHEEL_MONTHLY_INR;
  const unit = oldWheelMonthly ? "day" : { weekly: "week", monthly: "month" }[plan.period];
  const interval = oldWheelMonthly ? 30 : plan.interval;

  return {
    price: amount === null ? null : formatPriceINR(amount),
    cadence: interval === 1 ? `every ${unit}` : `every ${interval} ${unit}s`,
    maxCycles: plan.totalCount,
  };
}
