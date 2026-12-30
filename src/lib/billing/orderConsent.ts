/**
 * Ensures a reused pending payment_orders row durably carries auto-renew consent for the amount this checkout is
 * charging. A consent is a statement about a price, so it is only ever kept for the same one:
 *
 * - the incoming record states the recurring amount (`recurring_paise`), and a stored consent covers this checkout
 *   only when it states the same amount. A consent given for one price is never carried onto a checkout that
 *   charges another - a discounted plan and its full-price sibling are different prices, not different wording.
 * - a record that states no amount is the shape written before amounts were recorded. When the incoming record
 *   states none either, nothing changes: any stored consent is kept, exactly as before.
 * - when the stored consent does not cover this checkout it is replaced by the one the buyer has just given, and
 *   the earlier record is kept beside it in `consent_history` rather than thrown away.
 *
 * Returns false when the write fails, so callers can fail closed.
 */
export interface OrderConsentRecord {
  agreed?: boolean;
  version?: string;
  timestamp?: string;
  recorded_at?: string;
  /** The amount every renewal is charged, in paise. */
  recurring_paise?: number;
  [key: string]: unknown;
}

const CONSENT_HISTORY_LIMIT = 5;

const amountOf = (record: unknown): number | null => {
  const raw = (record as OrderConsentRecord | null | undefined)?.recurring_paise;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/** True when a stored consent was given for this recurring amount. A record with no amount covers nothing. */
export function consentCoversAmount(stored: unknown, recurringPaise: number | null | undefined): boolean {
  const want = amountOf({ recurring_paise: recurringPaise as number });
  const have = amountOf(stored);
  return want !== null && have !== null && want === have;
}

export async function ensureOrderConsent(
  supabaseAdmin: any,
  userId: string,
  order: { provider_order_id: string; metadata?: Record<string, any> | null },
  consent: OrderConsentRecord
): Promise<boolean> {
  const stored = order.metadata?.consent;
  const incomingAmount = amountOf(consent);

  // No amount on the incoming record: the shape every caller has today, so the rule is exactly the old one.
  if (incomingAmount === null && stored) return true;
  // A consent that states this amount covers the checkout.
  if (stored && consentCoversAmount(stored, consent.recurring_paise)) return true;

  const history = [
    ...(Array.isArray(order.metadata?.consent_history) ? order.metadata.consent_history : []),
    ...(stored ? [stored] : []),
  ].slice(-CONSENT_HISTORY_LIMIT);

  const { error } = await supabaseAdmin
    .from("payment_orders")
    .update({
      metadata: {
        ...(order.metadata || {}),
        consent,
        ...(history.length ? { consent_history: history } : {}),
      },
    })
    .eq("user_id", userId)
    .eq("provider_order_id", order.provider_order_id);
  return !error;
}
