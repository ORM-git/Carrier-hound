import { readRuntimeEnv } from "@/lib/env/runtimeEnv";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { ensureMandateNotChargeable } from "@/lib/billing/pendingMandate";

/**
 * Ends every Razorpay mandate an account still has, before the account goes (1 Jan 2027).
 *
 * Deleting an account used to write `canceled` on our own subscription row and never tell Razorpay. The mandate is what
 * charges the reader, not our row, so before this existed a deleted reader could go on being charged with no account
 * left to cancel it from. Since da7669849 the delete does not proceed until this returns `ok`: a mandate Razorpay has
 * not confirmed as ended answers 503 MANDATE_NOT_ENDED and the account stays whole, so a deleted reader cannot be
 * charged.
 *
 * Three places can name one: the subscription row, a checkout that row is still waiting for, and an order that was
 * opened and never closed (somebody can still approve that one in Razorpay's sheet). The row's status is not asked: a
 * `past_due` or `canceled` row of ours can stand beside a mandate that still charges.
 *
 * `ok` is true only when Razorpay confirmed each one, or there was none. Test-mode mandates take no money and a live key
 * cannot end them, so they are left out.
 */
export async function endAccountMandates(
  supabaseAdmin: any,
  userId: string,
  fetchFn?: typeof fetch,
): Promise<{ ok: boolean; ended: number; reason?: "read-failed" | "no-live-key" | "unconfirmed" }> {
  const [subs, orders] = await Promise.all([
    supabaseAdmin.from("subscriptions").select("subscription_id, metadata").eq("user_id", userId),
    supabaseAdmin.from("payment_orders").select("provider_order_id, mode").eq("user_id", userId).eq("status", "created"),
  ]);
  if (!Array.isArray(subs.data) || !Array.isArray(orders.data)) return { ok: false, ended: 0, reason: "read-failed" };

  const live = new Set<string>();
  const add = (id: unknown, mode: unknown) => {
    if (typeof id === "string" && id.startsWith("sub_") && mode !== "test") live.add(id);
  };
  for (const s of subs.data) {
    add(s.subscription_id, s.metadata?.mode);
    add(s.metadata?.pending_subscription_id, s.metadata?.pending_mode);
  }
  for (const o of orders.data) add(o.provider_order_id, o.mode);
  if (live.size === 0) return { ok: true, ended: 0 };

  // The same order as the route that creates the mandate.
  const keyId = readRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID") || readRuntimeEnv("RAZORPAY_KEY_ID");
  const keySecret = readRuntimeEnv("RAZORPAY_KEY_SECRET");
  if (!keyId || !keySecret || getRazorpayKeyMode(keyId) !== "live") return { ok: false, ended: 0, reason: "no-live-key" };

  // The page stops waiting for a deletion after eight seconds, and each mandate can take two calls.
  const gateway = { keyId, keySecret, fetchFn, timeoutMs: 3000 };
  const results = await Promise.all([...live].map((id) => ensureMandateNotChargeable(id, gateway)));
  const ended = results.filter(Boolean).length;
  return ended === live.size ? { ok: true, ended } : { ok: false, ended, reason: "unconfirmed" };
}
