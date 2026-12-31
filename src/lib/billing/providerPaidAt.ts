/**
 * The moment the provider says the money was taken, and the write that puts it on our order (31 Dec 2026).
 *
 * A subscription order is keyed by the mandate id in provider_order_id, so the payment that settled it had nowhere to
 * go: provider_payment_id stayed null, and paid_at was our own webhook write time - fine for a human reading the row,
 * wrong for anyone reconciling it against Razorpay.
 *
 * Two rules keep this safe on a money path:
 * - the provider's own clock is the only source. Razorpay's payment entity carries created_at and no separate paid_at,
 *   so that is what we use, and the webhook's own created_at only when the payment entity has none;
 * - the correction only ever moves paid_at EARLIER, to the provider's time. A replay, a retry, or a provider that
 *   answers with a later timestamp can never push a paid order's time forward, and a write failure is logged and
 *   swallowed - bookkeeping must not turn a captured payment into a webhook failure.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "billing/providerPaidAt" } });

/** How far ahead of our clock a provider timestamp may sit before we refuse it as unusable. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

function isoFromEpochSeconds(value: unknown, nowMs: number): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  const ms = Math.round(value * 1000);
  if (ms > nowMs + FUTURE_TOLERANCE_MS) return null;
  return new Date(ms).toISOString();
}

/**
 * The provider's paid time for a payment, as an ISO string, or null when the payload carries nothing usable.
 *
 * @param paymentEntity the Razorpay payment entity from the webhook payload (or the verified payment)
 * @param eventCreatedAt the webhook payload's own created_at, used only when the payment entity has no timestamp
 */
export function providerPaidAt(
  paymentEntity: { created_at?: unknown } | null | undefined,
  eventCreatedAt: unknown,
  nowMs: number = Date.now()
): string | null {
  return (
    isoFromEpochSeconds(paymentEntity?.created_at, nowMs) ?? isoFromEpochSeconds(eventCreatedAt, nowMs)
  );
}

/**
 * Puts the provider's paid time on the order it settled, when our own row says something later.
 *
 * Idempotent: once the row carries the provider's time (or an earlier one) nothing is written. Never throws.
 */
export async function recordProviderPaidAt(
  supabase: SupabaseClient,
  ref: { orderId?: string | null; paidAt?: string | null }
): Promise<"corrected" | "unchanged" | "skipped"> {
  const orderId = typeof ref.orderId === "string" ? ref.orderId.trim() : "";
  const paidAt = typeof ref.paidAt === "string" ? ref.paidAt.trim() : "";
  if (!orderId || !paidAt || Number.isNaN(Date.parse(paidAt))) return "skipped";

  try {
    const { data: row, error: readErr } = await supabase
      .from("payment_orders")
      .select("id, status, paid_at")
      .eq("id", orderId)
      .maybeSingle();

    if (readErr) {
      log.warn("Could not read the order's paid_at before correcting it", { orderId, error: readErr.message });
      return "skipped";
    }
    if (!row || row.status !== "paid") return "skipped";
    // Only a correction backwards. A row already at the provider's time, or earlier, is left alone.
    if (row.paid_at && Date.parse(row.paid_at) <= Date.parse(paidAt)) return "unchanged";

    const { error: writeErr } = await supabase
      .from("payment_orders")
      .update({ paid_at: paidAt })
      .eq("id", orderId)
      .eq("status", "paid");

    if (writeErr) {
      log.warn("Could not record the provider's paid_at on the order", { orderId, paidAt, error: writeErr.message });
      return "skipped";
    }
    log.info("Order paid_at set from the provider's own time", { orderId, paidAt, previous: row.paid_at ?? null });
    return "corrected";
  } catch (err: any) {
    log.warn("Unexpected failure recording the provider's paid_at", {
      orderId,
      paidAt,
      error: err?.message || String(err),
    });
    return "skipped";
  }
}
