/**
 * The renewal sentences each policy surface publishes (30 Dec 2026, second revision).
 *
 * All three plans renew automatically - the owner is creating a Razorpay subscription plan for Weekly, Monthly and
 * Quarterly alike, each at its own price with a cycle cap that comes to about a year. So the pages say that on every
 * surface, unconditionally: Razorpay reviews the live pages, and copy that appeared only once a flag flipped would
 * show them the prepaid-only page they objected to while the flag waited on the same unlock.
 *
 * `NEXT_PUBLIC_AUTORENEW_ENABLED` still governs whether the product can CHARGE a renewal. It does not govern what
 * the page says, and there is deliberately no second copy here for the flag-off state: one state on the page, one
 * switch on the product.
 *
 * The prices and the caps are read from the plan config and the auto-renew plan map, so the sentence cannot drift
 * from what the product will actually charge.
 */
import { formatPriceINR, PLAN_PRICING, PREPAID_PRICE_SUMMARY } from "@/config/plans";
import { AUTORENEW_PLANS, type AutoRenewPlanCode } from "@/lib/billing/autorenewPlans";

export type RenewalCopy = {
  /** `/terms` §3 - the "Plans and renewal" list item: what each plan costs, how often, and for how long. */
  terms: string;
  /** `/terms` §4 - cancellation and what happens to access after it. A different sentence, not the same block again. */
  cancellation: string;
  /** `/refund-policy` - the "Plans and Pricing" paragraph's renewal half. */
  refund: string;
  /** `/pricing` - the answer to "Does my plan renew automatically?". */
  pricingFaq: string;
};

/**
 * How each plan's period reads in a sentence, built from the spec rather than typed beside it.
 *
 * This is the part that decides when money is taken, so a second copy of it is the most expensive kind: the
 * Quarterly spec bills every 3 months (period `monthly`, interval 3), and a hand-written "every 3 months" beside it
 * would go on saying 3 after the interval moved to 4. The wording follows the spec, including the singular/plural.
 */
const PERIOD: Record<AutoRenewPlanCode, string> = Object.fromEntries(
  (Object.keys(AUTORENEW_PLANS) as AutoRenewPlanCode[]).map((code) => {
    const { period, interval } = AUTORENEW_PLANS[code];
    const noun = { weekly: ["week", "weeks"], monthly: ["month", "months"] }[period];
    const unit = interval === 1 ? noun[0] : `${interval} ${noun[1]}`;
    return [code, `every ${unit}`];
  })
) as Record<AutoRenewPlanCode, string>;

/** One plan's renewal clause: price, period and cap, all read from the plan map. */
const clause = (code: AutoRenewPlanCode): string =>
  `${formatPriceINR(PLAN_PRICING[code].price_inr)} ${PERIOD[code]}, up to ${AUTORENEW_PLANS[code].totalCount} cycles`;

const WEEKLY = clause("weekly");
const MONTHLY = clause("monthly");
const QUARTERLY = clause("quarterly");

export function renewalCopy(): RenewalCopy {
  return {
    terms: `All three plans renew automatically: Weekly at ${WEEKLY}, Monthly at ${MONTHLY}, and Quarterly at ${QUARTERLY} - each cap is about a year of service. Your payment method is billed automatically at the start of each period until you cancel or that plan's cap is reached. You can cancel at any time before the next billing date from Settings > Billing, and cancellation takes effect at the end of the period you have already paid for. Plan prices: ${PREPAID_PRICE_SUMMARY}.`,
    cancellation: `All three plans renew automatically, and you can cancel at any time before the next billing date from Settings > Billing. Cancellation takes effect at the end of the period you have already paid for: your account returns to the free tier when that period ends, and you keep premium access until then.`,
    refund: `All three plans renew automatically - Weekly at ${WEEKLY}, Monthly at ${MONTHLY}, Quarterly at ${QUARTERLY} - and each cap is about a year of service. Cancelling stops the next charge and access continues to the end of the period you have paid for.`,
    pricingFaq: `Yes. Weekly renews at ${WEEKLY}, Monthly at ${MONTHLY}, and Quarterly at ${QUARTERLY}. You can cancel at any time from Settings > Billing, and access continues to the end of the period you have paid for.`,
  };
}

/**
 * The authorisation sentence on a plan's consent box, built from the same price and period the page and the policy
 * state (owner, 30 Dec 2026). A box that said "₹799/month" could not authorise a ₹479 charge, so this takes the plan
 * and nothing else - there is no second copy of a price here to drift.
 *
 * `discounted` is the wheel buyer's case (30 Dec 2026): they subscribe to the discounted plan, which charges its own
 * amount on its own cadence - daily 7 / 30 / 90 - so the sentence names 479 "every 30 days", not 479 "every month".
 * The record the route stores carries that same amount and that same plan, which is why both come from the spec here
 * rather than from the catalogue price and a word.
 */
export function autoRenewConsentSentence(
  code: AutoRenewPlanCode,
  options: { discounted?: boolean } = {},
): string {
  const spec = AUTORENEW_PLANS[code];
  const discounted = options.discounted === true;
  const amountInr = discounted
    ? Math.round(spec.discountedAmountPaise / 100)
    : PLAN_PRICING[code].price_inr;
  const period = discounted ? spec.discountedPeriod : spec.period;
  const interval = discounted ? spec.discountedInterval : spec.interval;
  const cadence =
    period === "daily"
      ? interval === 1
        ? "every day"
        : `every ${interval} days`
      : PERIOD[code];
  return `I authorize Career Monke to charge ${formatPriceINR(amountInr)} ${cadence}, up to ${spec.totalCount} cycles, until cancelled. I can cancel anytime from Settings.`;
}
