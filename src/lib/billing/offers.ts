// Server-issued pricing-page offer: a gate, never a second price (owner, 31 Dec 2026). A valid offer lets a checkout
// go on, and the amount is always the catalog price. The server owns the percent and the expiry; the client only
// displays them. Wheel eligibility is first-time payers only: consumed = a paid order before
// the offer was issued (migration 20261205b). DB access goes through service-role rpc functions (migrations 20261204a, 20261205b, 20261212a).
//
// One row per user, and that row is reissued once it lapses unused (20261212a): a wheel that looks alive has
// to produce a usable offer. Before that change a short-lived offer that went unpaid was dead for good while
// the page kept inviting the spin, and the only way to be charged was the full list price. The window is ten
// minutes (owner, 14 Dec 2026: "wohi rakho", after a 24-hour window was tried and reverted the same day).
// What never comes back is a used offer, or a row for a user who has already paid: 20261212a rewrites a row
// only when it has lapsed and the user has no paid order.

import { getOwnedPlan } from "@/lib/billing/planEligibility";
import { PLAN_DEFINITIONS } from "@/lib/billing/quota";

/** The wheel slice the owner chose. Fixed on the server, never taken from the request. */
export const OFFER_PERCENT = 40;
/**
 * How long a claimed offer can be used, in minutes. Ten minutes, which is what the owner settled on for the
 * second time on 14 Dec 2026: the 24-hour window he asked for that morning was reverted in the evening, and
 * when he saw a ten-minute countdown on his own screen he said "wohi rakho" - keep exactly that. The window
 * started at 10 minutes on 5 Dec, so this is the original value restored. public.issue_pricing_offer accepts
 * 1 to 1440 minutes (20261204a, kept in 20261212a), so no migration is needed at either end of that range.
 */
export const OFFER_MINUTES = 10;
/** Issue-time plan label stored on the row (the DB constraint allows only 'monthly'). The offer opens
 *  a checkout for any plan. */
export const OFFER_PLAN_CODE = "monthly" as const;
/** Plans an offer opens: any of the three paid plans. */
export const OFFER_PLAN_CODES = ["weekly", "monthly", "quarterly"] as const;
export const ALLOWED_OFFER_PERCENTS = [10, 15, 20, 30, 40, 50] as const;

export type OfferStatus = "active" | "expired" | "used";

export interface OfferRow {
  id: string;
  plan_code: string;
  percent: number;
  issued_at: string;
  expires_at: string;
  server_now: string;
  expired: boolean;
  consumed: boolean;
}

export interface OfferView {
  id: string;
  status: OfferStatus;
  plan: typeof OFFER_PLAN_CODE;
  issuedAt: string;
  expiresAt: string;
  serverNow: string;
  regularPaise: number;
  discountedPaise: number;
}

export function offerStatus(row: Pick<OfferRow, "expired" | "consumed">): OfferStatus {
  if (row.consumed) return "used";
  if (row.expired) return "expired";
  return "active";
}

function normalizeRow(data: unknown): OfferRow | null {
  const r = Array.isArray(data) ? data[0] : data;
  if (!r || typeof r !== "object") return null;
  const o = r as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.percent !== "number") return null;
  return {
    id: o.id,
    plan_code: String(o.plan_code ?? ""),
    percent: o.percent,
    issued_at: String(o.issued_at ?? ""),
    expires_at: String(o.expires_at ?? ""),
    server_now: String(o.server_now ?? ""),
    expired: o.expired === true,
    consumed: o.consumed === true,
  };
}

export function toOfferView(row: OfferRow): OfferView {
  const regular = PLAN_DEFINITIONS[OFFER_PLAN_CODE].price_paise;
  return {
    id: row.id,
    status: offerStatus(row),
    plan: OFFER_PLAN_CODE,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    serverNow: row.server_now,
    regularPaise: regular,
    // The wheel is a gate, never a second price (owner, 31 Dec 2026): a wheel buyer is shown the price they pay.
    discountedPaise: regular,
  };
}

export type OfferLookup = { ok: true; row: OfferRow | null } | { ok: false };

export async function getOffer(supabaseAdmin: any, userId: string): Promise<OfferLookup> {
  const { data, error } = await supabaseAdmin.rpc("get_pricing_offer", { p_user_id: userId });
  if (error) return { ok: false };
  return { ok: true, row: normalizeRow(data) };
}

export async function issueOffer(supabaseAdmin: any, userId: string): Promise<OfferLookup> {
  const { data, error } = await supabaseAdmin.rpc("issue_pricing_offer", {
    p_user_id: userId,
    p_percent: OFFER_PERCENT,
    p_minutes: OFFER_MINUTES,
  });
  if (error) return { ok: false };
  return { ok: true, row: normalizeRow(data) };
}

export type OfferCheck =
  | { ok: true; offerId: string; percent: number; regularPaise: number; amountPaise: number }
  | { ok: false; code: "OFFER_UNAVAILABLE" | "OFFER_INVALID" | "OFFER_EXPIRED" | "OFFER_USED" | "OFFER_PLAN_MISMATCH"; status: number };

/**
 * Validate an offer for an order. The offer is a gate (owner, 31 Dec 2026): the amount is the plan price, whatever the
 * row's percent says. Fail closed: any doubt refuses the order.
 */
export async function validateOfferForOrder(
  supabaseAdmin: any,
  userId: string,
  offerId: unknown,
  pricing: { type: string; code: string; amount_paise: number },
): Promise<OfferCheck> {
  if (typeof offerId !== "string" || !/^[0-9a-f-]{36}$/i.test(offerId)) return { ok: false, code: "OFFER_INVALID", status: 409 };
  if (pricing.type !== "plan" || !(OFFER_PLAN_CODES as readonly string[]).includes(pricing.code)) {
    return { ok: false, code: "OFFER_PLAN_MISMATCH", status: 409 };
  }
  const lookup = await getOffer(supabaseAdmin, userId);
  if (!lookup.ok) return { ok: false, code: "OFFER_UNAVAILABLE", status: 503 };
  const row = lookup.row;
  if (!row || row.id.toLowerCase() !== offerId.toLowerCase() || row.plan_code !== OFFER_PLAN_CODE) {
    return { ok: false, code: "OFFER_INVALID", status: 409 };
  }
  if (row.consumed) return { ok: false, code: "OFFER_USED", status: 409 };
  if (row.expired) return { ok: false, code: "OFFER_EXPIRED", status: 409 };
  if (!(ALLOWED_OFFER_PERCENTS as readonly number[]).includes(row.percent)) return { ok: false, code: "OFFER_INVALID", status: 409 };
  return { ok: true, offerId: row.id, percent: row.percent, regularPaise: pricing.amount_paise, amountPaise: pricing.amount_paise };
}

/** True when this account has a paid order, from any plan at any time. The wheel and promo codes read the same fact. */
export async function hasPaidBefore(supabaseAdmin: any, userId: string): Promise<{ ok: true; paid: boolean } | { ok: false }> {
  const { data, error } = await supabaseAdmin
    .from("payment_orders").select("id").eq("user_id", userId).eq("status", "paid").limit(1);
  if (error) return { ok: false };
  return { ok: true, paid: Array.isArray(data) ? data.length > 0 : Boolean(data) };
}

/**
 * The gate for a plan checkout that carries no spin and no promo code (owner, 31 Dec 2026: one of the two is mandatory
 * before Buy). An account that has paid before passes, and so does one that holds a plan now: neither can use the wheel
 * or a code. null = the checkout may go on. Fail closed: when the orders cannot be read, nothing is sold.
 */
export async function firstCheckoutRefusal(
  supabaseAdmin: any,
  userId: string,
): Promise<{ status: number; code: "OFFER_REQUIRED" | "OFFER_UNAVAILABLE"; error: string } | null> {
  const before = await hasPaidBefore(supabaseAdmin, userId);
  if (!before.ok) return { status: 503, code: "OFFER_UNAVAILABLE", error: "Could not check your account. Please try again shortly." };
  if (before.paid) return null;
  const owned = await getOwnedPlan(supabaseAdmin, userId);
  if (owned.ok && owned.plan) return null;
  return { status: 409, code: "OFFER_REQUIRED", error: "Spin the wheel or use a promo code before you buy." };
}

/** An offer order may still be paid and verified this long after the offer expired (checkout is already open). */
export const OFFER_VERIFY_GRACE_MINUTES = 15;

export interface OpenOfferOrderRow {
  provider_order_id: string | null;
  amount_paise: number | null;
  currency: string | null;
  mode: string | null;
  status: string;
}
export type OpenOfferOrder = { ok: true; exists: boolean; order: OpenOfferOrderRow | null } | { ok: false };

/**
 * The created or paid order already linked to this offer FOR THIS PLAN, if any. One non-failed order per offer
 * per plan; the partial unique index over (offer_id, plan_code) (migration 20261205b) is the hard guarantee, so
 * the three discounted plan checkouts can coexist while a second order for the same plan stays impossible.
 * The routes REUSE an unpaid created order (same Razorpay order, same amount) instead of refusing, so an
 * abandoned checkout never locks the plan and a checkout the user is still paying is never invalidated.
 * A read error (for example the offer_id column is not applied yet) fails closed.
 */
export async function findOpenOfferOrder(
  supabaseAdmin: any,
  offerId: string,
  planCode: string,
  userId?: string
): Promise<OpenOfferOrder> {
  // Live, 20 Dec 2026: this lookup was not scoped to the reader, and the unique index behind it
  // (payment_orders_one_open_order_per_offer_plan) keyed on (offer_id, plan_code) without user_id. One reader's open
  // offer order could therefore answer for another reader on the same offer and plan - a 409 OFFER_ORDER_PENDING for
  // someone who never placed that order, which is the opposite of the 20 Dec call (do not block buying). The reader
  // is now part of both the lookup and the index (migration 20261220a).
  let query = supabaseAdmin
    .from("payment_orders")
    .select("provider_order_id, amount_paise, currency, mode, status")
    .eq("offer_id", offerId)
    .eq("plan_code", planCode);
  if (userId) query = query.eq("user_id", userId);
  const { data, error } = await query.in("status", ["created", "paid"]).limit(1);
  if (error) return { ok: false };
  const row = Array.isArray(data) ? data[0] : data;
  return { ok: true, exists: Boolean(row), order: row ? (row as OpenOfferOrderRow) : null };
}

/**
 * Reusable = still unpaid, same mode, same server-computed amount, has a provider order id. A subscription's row is
 * never reusable here: its id is a `sub_` mandate, which the one-time payment sheet cannot open.
 */
export function reusableOfferOrder(order: OpenOfferOrderRow | null, amountPaise: number, mode: string): OpenOfferOrderRow | null {
  if (!order || order.status !== "created" || !order.provider_order_id) return null;
  if (order.provider_order_id.startsWith("sub_")) return null;
  if (order.amount_paise !== amountPaise || order.mode !== mode) return null;
  return order;
}

export type OfferVerifyCheck = { ok: true } | { ok: false; code: "OFFER_EXPIRED" | "OFFER_UNAVAILABLE"; status: number };

/** Verify gate for an order that carries an offer: refuse once server time is past expires_at plus the grace. */
export async function checkOfferOrderStillPayable(supabaseAdmin: any, userId: string, offerId: string): Promise<OfferVerifyCheck> {
  const lookup = await getOffer(supabaseAdmin, userId);
  if (!lookup.ok || !lookup.row || lookup.row.id.toLowerCase() !== offerId.toLowerCase()) {
    return { ok: false, code: "OFFER_UNAVAILABLE", status: 503 };
  }
  const exp = Date.parse(lookup.row.expires_at);
  const now = Date.parse(lookup.row.server_now);
  if (!Number.isFinite(exp) || !Number.isFinite(now)) return { ok: false, code: "OFFER_UNAVAILABLE", status: 503 };
  if (now > exp + OFFER_VERIFY_GRACE_MINUTES * 60_000) return { ok: false, code: "OFFER_EXPIRED", status: 409 };
  return { ok: true };
}
