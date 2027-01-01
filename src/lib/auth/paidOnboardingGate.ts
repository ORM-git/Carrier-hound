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
 *   "unconfigured" - the deploy has no service-role client, so the read never ran. It fails open like
 *               "unknown" (the reader is not blocked), but it is a deploy fault rather than a reader
 *               state, and it is logged as one: a build that cannot gate must be loud, not quiet.
 *               Owner, 21 Dec 2026, via main: "a deploy that cannot gate should be loud, not quiet".
 *
 * The gate only ever applies to an account that has NOT finished onboarding, so a completed account is
 * grandfathered: nothing here can send a reader who is already using the product to a payment page
 * because their plan lapsed.
 */
import { isMandateAuthorised } from "@/lib/billing/pendingMandate";
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { createLogger } from "@/lib/observability/logger";
import { getValidReturnUrl } from "./returnTo";

const log = createLogger({ context: { module: "auth/paidOnboardingGate" } });

export type PaidGateState = "paid" | "unpaid" | "unknown" | "unconfigured";

/**
 * Reads the reader's own plan, with the service-role client the middleware already holds.
 * Never throws: a failure is "unknown", which callers must treat as "do not block".
 */
export async function evaluatePaidGate(
  adminClient: any,
  userId: string | null | undefined
): Promise<PaidGateState> {
  // A missing service-role client is not a reader state: the read cannot run at all, so the deploy is
  // not gating and nobody would notice from the outside. Fail open, as before, and say so loudly.
  if (!adminClient) {
    log.error("paid gate has no service-role client; the deploy cannot gate and is failing open", {
      consequence: "unpaid readers are not sent to pricing",
    });
    return "unconfigured";
  }
  if (!userId || typeof userId !== "string") return "unknown";
  try {
    const entitlement = await getServerEntitlementOrNull(userId, adminClient);
    if (!entitlement) return "unknown";
    return entitlement.isPro ? "paid" : "unpaid";
  } catch {
    return "unknown";
  }
}

/** How long a checkout may still be settling. The same hour as LIVE_CHECKOUT_WINDOW_MS in UnconfirmedOrdersNotice. */
const LIVE_CHECKOUT_MS = 60 * 60 * 1000;

/**
 * True when an account with no plan row has paid for a plan, or when that cannot be read (owner's side, 31 Dec 2026:
 * an opened checkout is not payment; a paying customer locked out is worse than a bypass).
 *
 * A paid plan order is payment. An auto-renew order stays "created" until the webhook answers, while the browser leaves
 * for setup as soon as the mandate is authorised, so for a recent one Razorpay is asked. "Not authorised" is the only
 * answer that refuses. A failed orders read, missing keys or no answer from Razorpay all let the reader in.
 *
 * settlingOnly: a paid order counts only while it is an hour old at most, so an old order is not a plan for an account
 * whose plan has ended. For a caller that gives out what a plan sells.
 */
export async function hasPaidForPlan(
  adminClient: any,
  userId: string,
  gateway: { keyId?: string; keySecret?: string },
  options: { settlingOnly?: boolean } = {}
): Promise<boolean> {
  try {
    const { data, error } = await adminClient
      .from("payment_orders")
      .select("status, provider_order_id, created_at")
      .eq("user_id", userId)
      .not("plan_code", "is", null)
      .in("status", ["created", "paid"])
      .order("created_at", { ascending: false })
      .limit(20);
    if (error || !Array.isArray(data)) return true;
    const isRecent = (order: any) => Date.now() - Date.parse(order.created_at) <= LIVE_CHECKOUT_MS;
    if (data.some((order) => order.status === "paid" && (!options.settlingOnly || isRecent(order)))) return true;
    const settling = data.find((order) =>
      order.status === "created" && String(order.provider_order_id ?? "").startsWith("sub_") && isRecent(order));
    if (!settling) return false;
    if (!gateway.keyId || !gateway.keySecret) return true;
    const { keyId, keySecret } = gateway;
    return (await isMandateAuthorised(settling.provider_order_id, { keyId, keySecret, timeoutMs: 3000 })) !== false;
  } catch {
    return true;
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
