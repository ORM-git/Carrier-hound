import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "billing/paymentOrderPaymentId" } });

export type ProviderPaymentOutcome =
  | "recorded"
  | "already_recorded"
  | "conflict"
  | "not_paid"
  | "skipped";

export interface ProviderPaymentReference {
  /** The provider's order id (order_...), which is payment_orders.provider_order_id. */
  providerOrderId?: string | null;
  /** The provider's payment id (pay_...). The webhook takes it from payload.payment.entity.id. */
  paymentId?: string | null;
  /** Method the provider reported on the captured payment. */
  method?: string | null;
  /** Amount actually captured, in paise. */
  amountPaise?: number | null;
}

/**
 * Records the payment that settled an order on the order row, in the same request that marks the row paid.
 *
 * Three properties matter and each is deliberate:
 * - it only writes onto a row that is already `paid`, so a payment id can never land on an unpaid order;
 * - it only writes where no payment id is recorded yet, so a webhook replay can never replace the payment that
 *   actually settled the order. A different id already on the row is logged and left alone, never overwritten;
 * - it never throws. Bookkeeping must not turn a captured payment into a webhook failure and a retry storm, so every
 *   problem comes back as an outcome the caller can log.
 */
export async function recordProviderPayment(
  supabase: SupabaseClient,
  ref: ProviderPaymentReference
): Promise<ProviderPaymentOutcome> {
  try {
    return await record(supabase, ref);
  } catch (err: any) {
    // A client that throws (a stub, a dropped connection, a proxy) must not take the webhook down with it.
    log.error("Unexpected failure recording provider payment id", {
      providerOrderId: ref.providerOrderId,
      paymentId: ref.paymentId,
      error: err?.message || String(err),
    });
    return "skipped";
  }
}

async function record(supabase: SupabaseClient, ref: ProviderPaymentReference): Promise<ProviderPaymentOutcome> {
  const providerOrderId = typeof ref.providerOrderId === "string" ? ref.providerOrderId.trim() : "";
  const paymentId = typeof ref.paymentId === "string" ? ref.paymentId.trim() : "";
  if (!providerOrderId || !paymentId) return "skipped";

  const method = typeof ref.method === "string" && ref.method.trim() ? ref.method.trim() : null;
  const amountPaise =
    typeof ref.amountPaise === "number" && Number.isFinite(ref.amountPaise) ? Math.round(ref.amountPaise) : null;

  const { data: updated, error } = await supabase
    .from("payment_orders")
    .update({
      provider_payment_id: paymentId,
      provider_payment_method: method,
      provider_amount_paise: amountPaise,
    })
    .eq("provider_order_id", providerOrderId)
    .eq("status", "paid")
    .is("provider_payment_id", null)
    .select("id");

  if (error) {
    // 23505 is the unique index saying this payment is already recorded on another order. That is a reconciliation
    // finding, not a webhook failure: log it and let the webhook answer the provider normally.
    if ((error as { code?: string }).code === "23505") {
      log.warn("Provider payment id is already recorded on another order", { providerOrderId, paymentId });
      return "conflict";
    }
    log.error("Failed to record provider payment id", { providerOrderId, paymentId, error: error.message });
    return "skipped";
  }

  if (updated && updated.length > 0) {
    log.info("Recorded provider payment id", { providerOrderId, paymentId, method, amountPaise });
    return "recorded";
  }

  // Nothing was written: the row is not paid yet, or it already carries a payment id.
  const { data: existing } = await supabase
    .from("payment_orders")
    .select("id, status, provider_payment_id")
    .eq("provider_order_id", providerOrderId)
    .maybeSingle();

  if (!existing) {
    log.warn("Order row missing while recording provider payment id", { providerOrderId, paymentId });
    return "skipped";
  }
  if (existing.provider_payment_id === paymentId) return "already_recorded";
  if (existing.status !== "paid") return "not_paid";

  log.warn("Order already carries a different provider payment id; left unchanged", {
    providerOrderId,
    recordedPaymentId: existing.provider_payment_id,
    incomingPaymentId: paymentId,
  });
  return "conflict";
}
