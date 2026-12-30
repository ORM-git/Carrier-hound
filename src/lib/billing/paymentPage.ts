/**
 * A payment made on the owner's Razorpay Payment Page (30 Dec 2026).
 *
 * No payment_orders row exists for it, and the payload names no page. The page's one required field ("CareerMonke account
 * email"), sent in `notes`, marks the payment and names the account. Granted only when exactly one confirmed account has
 * that address; everything else is recorded for a person. The amount picks the plan, in 20261230g.
 */
import { recordFailedEvent } from "@/lib/events/failedEvents";
import { capturePaymentEvent, paymentPersonProperties } from "@/lib/analytics/posthogServer";
import { invalidateFeedPrepool } from "@/lib/jobs/feedPrepoolCache";

export const PAYMENT_PAGE_SOURCE = "razorpay_payment_page";

/** Razorpay's email when the buyer gave none. */
const PLACEHOLDER_EMAIL = "void@razorpay.com";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface PagePayment {
  paymentId: string;
  /** The page's own Razorpay order id. Never one of ours. */
  orderId: string | null;
  amountPaise: number | null;
  currency: string | null;
  method: string | null;
  email: unknown;
  notes: Record<string, unknown>;
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const labelKey = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");

function email(v: unknown): string | null {
  const e = text(v)?.toLowerCase() ?? "";
  return EMAIL.test(e) && e !== PLACEHOLDER_EMAIL ? e : null;
}

/** Labels compare without case, spaces or punctuation: "careermonke_account_email" is the same label. */
function noteUnder(notes: Record<string, unknown>, label: string): unknown {
  const wanted = labelKey(label);
  return wanted ? Object.entries(notes).find(([k]) => labelKey(k) === wanted)?.[1] : undefined;
}

/** Null for a payment that cannot be the page's: our checkout stamps notes.user_id, a mandate's charge has an invoice. */
export function readPagePayment(payload: any): PagePayment | null {
  const payment = payload?.payload?.payment?.entity;
  const order = payload?.payload?.order?.entity;
  const paymentId = text(payment?.id);
  if (!paymentId || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) return null;
  const notes = { ...(order?.notes ?? {}), ...(payment.notes ?? {}) };
  if (notes.user_id || payment.invoice_id || payment.subscription_id) return null;
  return {
    paymentId,
    orderId: text(order?.id) ?? text(payment.order_id),
    amountPaise: Number.isInteger(payment.amount) ? payment.amount : null,
    currency: text(payment.currency),
    method: text(payment.method),
    email: payment.email,
    notes,
  };
}

/** Not in the database yet. Retrying cannot fix that, and a day of 500s disables the whole webhook. */
const functionMissing = (e: any) => e?.code === "PGRST202" || e?.code === "42883";

/** The answer for this delivery, or null when an order row of ours exists. */
export async function settlePagePayment(input: {
  page: PagePayment;
  accountField: string;
  mode: "test" | "live";
  eventType: string;
  eventId: string;
  supabaseAdmin: any;
  log: any;
  env?: Record<string, any>;
}): Promise<{ status: number; body: Record<string, unknown> } | null> {
  const { page, mode, eventType, eventId, supabaseAdmin, log, env } = input;

  if (page.orderId) {
    const { data, error } = await supabaseAdmin
      .from("payment_orders")
      .select("id")
      .eq("provider_order_id", page.orderId)
      .maybeSingle();
    if (error || data) return null;
  }

  // Ids and the amount only, none of the buyer's details.
  const record = (reason: string) =>
    recordFailedEvent({
      source: PAYMENT_PAGE_SOURCE,
      eventId: page.paymentId,
      payload: {
        event: eventType,
        payment_id: page.paymentId,
        order_id: page.orderId,
        amount: page.amountPaise,
        currency: page.currency,
        mode,
        reason,
      },
      error:
        `Payment Page payment not granted: reason=${reason} payment=${page.paymentId} order=${page.orderId ?? "none"} ` +
        `amount=${page.amountPaise ?? "none"} ${page.currency ?? ""} mode=${mode}; ` +
        (reason === "DATABASE_ERROR" ? "Razorpay is retrying it, so wait a day before acting" : "grant it by hand or refund it"),
      supabaseClient: supabaseAdmin,
    });

  // 200 once the record is safe: failing for a day disables the webhook.
  const hold = async (reason: string) => {
    const saved = await record(reason);
    log.warn("[Razorpay Webhook] Payment Page payment held for a person", { paymentId: page.paymentId, reason });
    return saved.ok
      ? { status: 200, body: { received: true, held: true, reason, eventId } }
      : { status: 500, body: { error: "Held payment could not be recorded", code: "PAGE_PAYMENT_RECORD_FAILED" } };
  };
  const dbFailure = async (step: string, error: any) => {
    if (functionMissing(error)) return hold("SETUP_INCOMPLETE");
    log.error("[Razorpay Webhook] Payment Page database error", { step, error: error?.message || String(error) });
    await record("DATABASE_ERROR");
    return { status: 500, body: { error: "Payment Page payment not processed; retry", code: "DATABASE_ERROR" } };
  };

  const account = email(noteUnder(page.notes, input.accountField));
  if (!account) return hold("NO_ACCOUNT_EMAIL");

  // The account field alone can grant. The buyer's other addresses can only object.
  const others = [page.email, noteUnder(page.notes, "email")].map(email).filter((e): e is string => e !== null);
  const { data: rows, error: lookupErr } = await supabaseAdmin.rpc("payment_page_accounts", {
    p_emails: [...new Set([account, ...others])],
  });
  if (lookupErr) return dbFailure("lookup", lookupErr);
  const matches: { email: string; user_id: string }[] = rows ?? [];
  const userId = matches.find((m) => m.email === account)?.user_id;
  if (!userId) return hold("NO_MATCH");
  if (matches.some((m) => m.user_id !== userId)) return hold("TWO_ACCOUNTS_MATCH");

  const { data: res, error: grantErr } = await supabaseAdmin.rpc("fulfil_payment_page_payment", {
    p_payment_id: page.paymentId,
    p_order_id: page.orderId,
    p_user_id: userId,
    p_amount_paise: page.amountPaise,
    p_currency: page.currency,
    p_method: page.method,
    p_expected_mode: mode,
  });
  if (grantErr) return dbFailure("grant", grantErr);
  if (!res?.success) return hold(res?.code || "GRANT_REFUSED");
  if (res.already_paid) return { status: 200, body: { received: true, alreadyPaid: true, eventId } };

  void invalidateFeedPrepool(userId).catch(() => false);
  await capturePaymentEvent({
    distinctId: userId,
    event: "payment_completed",
    plan: res.plan_code,
    kind: "plan",
    mode,
    amountPaise: page.amountPaise,
    currency: page.currency,
    transactionKey: page.orderId ?? page.paymentId,
    personProperties: paymentPersonProperties(res.plan_code, new Date()),
    env,
    supabaseClient: supabaseAdmin,
  });
  return {
    status: 200,
    body: { received: true, fulfilled: true, eventId, testMode: mode === "test", isPro: mode === "live" },
  };
}
