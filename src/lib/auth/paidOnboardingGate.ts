/**
 * src/lib/auth/paidOnboardingGate.ts
 *
 * Payment before onboarding.
 *
 * Owner, 16 Dec 2026 (app chat, verbatim): "signup karana signup ke baad payment karna uske baad hi
 * onboarding and resume" - a new account pays before it is onboarded or asked for a resume. This is
 * the second reversal of the same order: from 14 Dec it was sign up, onboarding, resume, then pricing;
 * it is now sign up, payment, onboarding, resume.
 *
 * What "paid" means is the server's own answer, never the client's: the subscriptions row that
 * getServerEntitlementOrNull reads with the service-role client. Three states, because a read that
 * failed is not evidence about the reader:
 *
 *   "paid"    - an active, trialing or in-grace subscription.
 *   "unpaid"  - the read answered and there is no active plan. The only state that may send a reader
 *               to pricing.
 *   "unknown" - the read failed. The gate fails open, exactly as the profile gate does: a database
 *               blip must not stand between a paying reader and their own account.
 *
 * The gate only ever applies to an account that has NOT finished onboarding, so a completed account is
 * grandfathered: nothing here can send a reader who is already using the product to a payment page
 * because their plan lapsed.
 */
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { getValidReturnUrl } from "./returnTo";

export type PaidGateState = "paid" | "unpaid" | "unknown";

/**
 * Reads the reader's own plan, with the service-role client the middleware already holds.
 * Never throws: a failure is "unknown", which callers must treat as "do not block".
 */
export async function evaluatePaidGate(
  adminClient: any,
  userId: string | null | undefined
): Promise<PaidGateState> {
  if (!adminClient || !userId || typeof userId !== "string") return "unknown";
  try {
    const entitlement = await getServerEntitlementOrNull(userId, adminClient);
    if (!entitlement) return "unknown";
    return entitlement.isPro ? "paid" : "unpaid";
  } catch {
    return "unknown";
  }
}

/**
 * The pricing page, carrying where the reader was going so payment can hand them back to it.
 * A destination that already is pricing is returned unchanged, so the gate cannot nest itself.
 */
export function pricingRedirectFor(destination: string): string {
  const safe = getValidReturnUrl(destination);
  if (safe === "/pricing" || safe.startsWith("/pricing?")) return safe;
  return `/pricing?next=${encodeURIComponent(safe)}`;
}
