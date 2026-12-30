/**
 * Auto-renew (Razorpay Subscriptions) plan mapping for the three prepaid price points.
 *
 * Razorpay plan IDs are never hardcoded: each plan reads its ID from the env var named here.
 * Quarterly bills every 3 months: period=monthly, interval=3.
 * total_count is the number of cycles before the mandate completes on its own, so it is five years of cycles on
 * every plan (owner, 30 Dec 2026): a one-year figure would silently end a subscription after a year. The cap is
 * large enough to be out of the way, and cancellation is the only thing that ends a subscription early.
 */
import { PLAN_PRICING } from "../../config/plans";

export type AutoRenewPlanCode = "weekly" | "monthly" | "quarterly";

export interface AutoRenewPlanSpec {
  planCode: AutoRenewPlanCode;
  envVar: string;
  /**
   * The Razorpay plan that charges the locked-in discounted price (owner, 30 Dec 2026). A wheel buyer subscribes
   * to this plan, so every renewal is charged the discounted amount; the discount is a plan, not an offer on the
   * first cycle. Unset means no discounted plan is configured and a claimed offer is refused, never silently
   * charged at full price.
   */
  discountedEnvVar: string;
  /**
   * The locked-in discounted price, in paise, that discountedEnvVar's plan must charge (owner, 30 Dec 2026, final):
   * weekly 299, monthly 479, quarterly 1,079 - 40% off 499 / 799 / 1,799 rounded to whole rupees, the same 40% the
   * wheel displays. A Razorpay plan exists for each of them, so the amount the plan charges is the amount the buyer
   * consents to, and nothing derives a price from the percentage at runtime.
   */
  discountedAmountPaise: number;
  /**
   * The period the discounted plan bills on. The discounted plans are created as DAILY plans of 7, 30 and 90 days
   * (owner, 30 Dec 2026), not the weekly/monthly pairs the full price uses, so validation expects that pair for the
   * discounted plan and the original one for the full-price plan.
   */
  discountedPeriod: "daily" | "weekly" | "monthly";
  /** The interval the discounted plan bills on: 7, 30 or 90 days. */
  discountedInterval: number;
  period: "weekly" | "monthly";
  interval: number;
  totalCount: number;
  amountPaise: number;
}

export const AUTORENEW_PLANS: Record<AutoRenewPlanCode, AutoRenewPlanSpec> = {
  weekly: {
    planCode: "weekly",
    envVar: "RAZORPAY_AUTORENEW_PLAN_WEEKLY",
    discountedEnvVar: "RAZORPAY_AUTORENEW_PLAN_WEEKLY_DISCOUNTED",
    discountedPeriod: "daily",
    discountedInterval: 7,
    discountedAmountPaise: 29900,
    period: "weekly",
    interval: 1,
    totalCount: 260,
    amountPaise: PLAN_PRICING.weekly.price_paise,
  },
  monthly: {
    planCode: "monthly",
    envVar: "RAZORPAY_AUTORENEW_PLAN_MONTHLY",
    discountedEnvVar: "RAZORPAY_AUTORENEW_PLAN_MONTHLY_DISCOUNTED",
    discountedPeriod: "daily",
    discountedInterval: 30,
    discountedAmountPaise: 47900,
    period: "monthly",
    interval: 1,
    totalCount: 60,
    amountPaise: PLAN_PRICING.monthly.price_paise,
  },
  quarterly: {
    planCode: "quarterly",
    envVar: "RAZORPAY_AUTORENEW_PLAN_QUARTERLY",
    discountedEnvVar: "RAZORPAY_AUTORENEW_PLAN_QUARTERLY_DISCOUNTED",
    discountedPeriod: "daily",
    discountedInterval: 90,
    discountedAmountPaise: 107900,
    period: "monthly",
    interval: 3,
    totalCount: 20,
    amountPaise: PLAN_PRICING.quarterly.price_paise,
  },
};

export function getAutoRenewPlan(planCode: string | null | undefined): AutoRenewPlanSpec | null {
  return planCode && Object.prototype.hasOwnProperty.call(AUTORENEW_PLANS, planCode)
    ? AUTORENEW_PLANS[planCode as AutoRenewPlanCode]
    : null;
}
