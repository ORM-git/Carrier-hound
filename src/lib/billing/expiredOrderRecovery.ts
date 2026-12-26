/**
 * A captured payment on an order we expired must still grant access.
 *
 * The abandoned-order sweep retires an unconfirmed order to `expired` only when the provider proves nothing was
 * paid and nothing was attempted. That proof can still be wrong in one direction: a reader can pay an order after
 * we retired it (an old checkout tab, a saved reference), and `fulfil_payment_order` refuses any status outside
 * ('created','paid') with ORDER_INVALID_STATE. The money would land and nothing would be granted, which is the
 * worst outcome in the whole sweep design. The reader-facing Cancel button has opened the same hole since 20 Dec.
 *
 * So before fulfilment, a route that has already proven a capture may reopen an `expired` row to `created`, and
 * then the unchanged RPC does the granting. The reopen is deliberately narrow:
 * - the row must still be `expired` (a paid row is the RPC's idempotency path, not this one);
 * - `paid_at` must be null, because a granted plan order sets it, so a set `paid_at` is our proof of a prior grant;
 * - an add-on order must have no `user_addon_credits` row for this order id (that table is unique on order_id);
 * - the provider's captured amount and currency must equal the row's amount and currency;
 * - the update re-checks status = 'expired' and paid_at is null in the statement, so a concurrent grant wins.
 * If any of that cannot be proven, nothing is written and the caller records it for a human.
 *
 * The SQL function is not redefined. Production's `fulfil_payment_order` carries a promo branch that no migration
 * records (found 21 Dec 2026), so a `create or replace` written from the repo would delete it.
 */

export type ReopenReason = "NOT_EXPIRED" | "REOPENED" | "ALREADY_GRANTED" | "NO_PROOF" | "RACE";

export interface ReopenOrderRow {
  status?: string | null;
  paid_at?: string | null;
  plan_code?: string | null;
  addon_code?: string | null;
  amount_paise?: number | null;
  currency?: string | null;
}

export interface CaptureProof {
  /** The provider's captured amount for this payment, in paise. */
  capturedAmountPaise: number;
  /** The provider's currency for this payment. */
  capturedCurrency: string;
  /** Whether an add-on credit row already exists for this order id. */
  hasAddonCredit: boolean;
}

/**
 * Pure decision. `REOPENED` means the row may be flipped back to `created` and fulfilled; every other value means
 * do not grant (or, for NOT_EXPIRED, nothing to do here: the caller's normal path applies).
 */
export function decideReopen(row: ReopenOrderRow, proof: CaptureProof): ReopenReason {
  if (!row || row.status !== "expired") return "NOT_EXPIRED";
  if (row.paid_at) return "ALREADY_GRANTED";
  if (row.addon_code && proof.hasAddonCredit) return "ALREADY_GRANTED";
  if (typeof row.amount_paise !== "number" || typeof proof.capturedAmountPaise !== "number") return "NO_PROOF";
  if (row.amount_paise !== proof.capturedAmountPaise) return "NO_PROOF";
  if (!row.currency || !proof.capturedCurrency || row.currency !== proof.capturedCurrency) return "NO_PROOF";
  return "REOPENED";
}

export interface ReopenInput {
  orderId: string;
  providerOrderId: string;
  userId: string;
  capturedAmountPaise: number;
  capturedCurrency: string;
}

/**
 * IO wrapper. Returns `NOT_EXPIRED` for the ordinary case (the caller carries on exactly as before) so this call
 * is safe to make unconditionally before fulfilment.
 */
export async function reopenExpiredOrderForCapture(
  supabaseAdmin: any,
  input: ReopenInput
): Promise<{ reopened: boolean; reason: ReopenReason }> {
  const { data: row, error } = await supabaseAdmin
    .from("payment_orders")
    .select("id, status, paid_at, plan_code, addon_code, amount_paise, currency")
    .eq("id", input.orderId)
    .eq("provider_order_id", input.providerOrderId)
    .eq("user_id", input.userId)
    .maybeSingle();

  if (error || !row) return { reopened: false, reason: "NO_PROOF" };
  if (row.status !== "expired") return { reopened: false, reason: "NOT_EXPIRED" };

  let hasAddonCredit = false;
  if (row.addon_code) {
    const { data: credit, error: creditErr } = await supabaseAdmin
      .from("user_addon_credits")
      .select("id")
      .eq("order_id", input.orderId)
      .limit(1);
    if (creditErr) return { reopened: false, reason: "NO_PROOF" };
    hasAddonCredit = Array.isArray(credit) && credit.length > 0;
  }

  const decision = decideReopen(row as ReopenOrderRow, {
    capturedAmountPaise: input.capturedAmountPaise,
    capturedCurrency: input.capturedCurrency,
    hasAddonCredit,
  });
  if (decision !== "REOPENED") return { reopened: false, reason: decision };

  const { data: updated, error: updateErr } = await supabaseAdmin
    .from("payment_orders")
    .update({ status: "created" }) // no updated_at: payment_orders has no such column (row 280)
    .eq("id", input.orderId)
    .eq("provider_order_id", input.providerOrderId)
    .eq("status", "expired")
    .is("paid_at", null)
    .select("id");

  if (updateErr) return { reopened: false, reason: "NO_PROOF" };
  if (!Array.isArray(updated) || updated.length === 0) return { reopened: false, reason: "RACE" };
  return { reopened: true, reason: "REOPENED" };
}
