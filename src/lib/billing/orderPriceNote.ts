import { normalizePlanCode } from "@/lib/billing/quota";
import { PLAN_PRICING } from "@/config/plans";

/**
 * Bug 8: payment history showed a weekly price that is no longer sold, with nothing saying so, so the
 * figure read as today's price. The amount charged was real and stays exactly as recorded - this only
 * decides when to say that it was what the order cost at the time and that the current price differs.
 *
 * It says nothing about why they differ, so it is true both when the list price moved and when the order
 * carried a discount. No current price is printed: the fix is a label, not a number.
 */
export function orderPriceNote(planCode: string | null | undefined, amountPaise: number): string | null {
  if (!planCode || !Number.isFinite(amountPaise)) return null;
  const code = normalizePlanCode(planCode);
  if (!code) return null;
  const current = PLAN_PRICING[code]?.price_paise;
  if (typeof current !== "number" || !Number.isFinite(current) || current <= 0) return null;
  if (current === amountPaise) return null;
  return "The amount shown is what this order cost at the time. This plan's current price is different.";
}
