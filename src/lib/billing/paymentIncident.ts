/**
 * Razorpay provider incident flags (record-only, owner review). Pure: no DB, no network.
 *
 * Builds the ONLY data stored for a refund / dispute / payment.failed webhook: an allow-listed summary of ids,
 * amount, currency, status, reason code and the captured flag. Every value must match a strict id/code pattern,
 * so free text, notes, email, contact, card, VPA, bank, name and signature data can never pass through.
 *
 * payment.failed is a webhook-reported failed attempt only: Razorpay may later send payment.captured for the
 * same transaction and does not send payment.failed for every authorisation-stage failure. Refunds and disputes
 * are flags only. Nothing here changes orders, access, subscriptions, credits or provider resources.
 */

export const PAYMENT_INCIDENT_SOURCE = "razorpay_payment_incident";

const REFUND_EVENTS = ["refund.created", "refund.processed", "refund.failed", "refund.speed_changed"];
const DISPUTE_EVENTS = [
  "payment.dispute.created",
  "payment.dispute.won",
  "payment.dispute.lost",
  "payment.dispute.closed",
  "payment.dispute.under_review",
  "payment.dispute.action_required",
];
/** The one incident event that is also a payment attempt, so it is the only one that can become analytics. */
export const PAYMENT_FAILED_EVENT = "payment.failed";
export const PAYMENT_INCIDENT_EVENTS: ReadonlySet<string> = new Set([PAYMENT_FAILED_EVENT, ...REFUND_EVENTS, ...DISPUTE_EVENTS]);

export interface PaymentIncidentSummary {
  event: string;
  provider_event_id: string | null;
  provider_order_id: string | null;
  provider_payment_id: string | null;
  refund_id: string | null;
  dispute_id: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  reason_code: string | null;
  captured: boolean | null;
}

const SAFE = /^[A-Za-z0-9_.:-]{1,120}$/;
export const safe = (v: unknown): string | null => (typeof v === "string" && SAFE.test(v.trim()) ? v.trim() : null);
const entity = (p: any, key: string): Record<string, any> | null => {
  const e = p?.payload?.[key]?.entity;
  return e && typeof e === "object" && !Array.isArray(e) ? e : null;
};

export interface WebhookEventDetails {
  /** What the event is about: a refund or dispute has an id of its own beside the payment's. */
  entity_id: string | null;
  order_id: string | null;
  payment_id: string | null;
  subscription_id: string | null;
  amount_paise: number | null;
  status: string | null;
}

/** All that is kept of a webhook body: ids, amount and status, for every event type (owner, 31 Dec 2026). */
export function webhookEventDetails(eventType: string, payload: any): WebhookEventDetails {
  const [payment, order, refund, dispute, subscription] = ["payment", "order", "refund", "dispute", "subscription"].map((k) => entity(payload, k));
  const subject = eventType.startsWith("payment.dispute.") ? dispute : { order, refund, subscription }[eventType.split(".")[0]] ?? payment;
  const amount = subject?.amount ?? payment?.amount;
  return {
    entity_id: safe(subject?.id),
    order_id: safe(order?.id) ?? safe(payment?.order_id),
    payment_id: safe(payment?.id) ?? safe(refund?.payment_id) ?? safe(dispute?.payment_id),
    subscription_id: safe(subscription?.id) ?? safe(payment?.subscription_id),
    amount_paise: Number.isSafeInteger(amount) && amount >= 0 ? amount : null,
    status: safe(subject?.status),
  };
}

/** Sanitized summary, or null when the verified payload lacks the entity this event type requires. */
export function summarizePaymentIncident(eventType: string, payload: any, providerEventId?: unknown): PaymentIncidentSummary | null {
  if (!PAYMENT_INCIDENT_EVENTS.has(eventType)) return null;
  const payment = entity(payload, "payment");
  const refund = entity(payload, "refund");
  const dispute = entity(payload, "dispute");
  const isRefund = REFUND_EVENTS.includes(eventType);
  const isDispute = DISPUTE_EVENTS.includes(eventType);
  const subject = isRefund ? refund : isDispute ? dispute : payment;
  if (!subject || !safe(subject.id)) return null;

  const amount = Number(subject.amount);
  const currency = typeof subject.currency === "string" ? subject.currency.trim().toUpperCase() : "";
  return {
    event: eventType,
    provider_event_id: safe(providerEventId),
    provider_order_id: safe(payment?.order_id),
    provider_payment_id: safe(payment?.id) ?? safe(refund?.payment_id) ?? safe(dispute?.payment_id),
    refund_id: isRefund ? safe(refund?.id) : null,
    dispute_id: isDispute ? safe(dispute?.id) : null,
    amount: subject.amount != null && Number.isFinite(amount) && amount >= 0 ? amount : null,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : null,
    status: safe(subject.status),
    reason_code: isDispute ? safe(dispute?.reason_code) : isRefund ? null : safe(payment?.error_reason) ?? safe(payment?.error_code),
    // false on a refund = Razorpay auto-refund of an uncaptured payment, not a refund of captured money
    captured: typeof payment?.captured === "boolean" ? payment.captured : null,
  };
}

/** Stable per provider entity, so a repeated delivery of the same event refreshes one incident row. */
export function paymentIncidentKey(s: PaymentIncidentSummary): string {
  return `${s.event}:${s.refund_id ?? s.dispute_id ?? s.provider_payment_id}`;
}

/** One-line description built only from the sanitized summary; it is the text GET /api/admin/replay shows. */
export function describePaymentIncident(s: PaymentIncidentSummary & { mode: string; payment_order_id: string | null }): string {
  const parts = [
    s.refund_id && `refund=${s.refund_id}`,
    s.dispute_id && `dispute=${s.dispute_id}`,
    s.provider_payment_id && `payment=${s.provider_payment_id}`,
    s.provider_order_id && `order=${s.provider_order_id}`,
    s.amount != null && `amount=${s.amount}${s.currency ? ` ${s.currency}` : ""}`,
    s.status && `status=${s.status}`,
    s.reason_code && `reason=${s.reason_code}`,
    s.captured != null && `captured=${s.captured}`,
    `mode=${s.mode}`,
    `matched_order=${s.payment_order_id ?? "none"}`,
  ].filter(Boolean);
  const note =
    s.event === "payment.failed"
      ? "webhook-reported failed attempt; a later payment.captured may follow; order and retry unchanged"
      : "flag only; access, order, refund and dispute state unchanged";
  return `${s.event} (record-only, owner review): ${parts.join(" ")}; ${note}`;
}
