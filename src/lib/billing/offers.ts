// Server-issued pricing-page offer: a percentage off the first period of each of the three paid plans
// (owner, 5 Dec 2026: after a valid spin the discount shows on weekly, monthly and quarterly, and each plan
// can be bought once at the discounted price inside the window). The server owns the percent and the expiry;
// the client only displays them. Wheel eligibility is first-time payers only: consumed = a paid order before
// the offer was issued (migration 20261205b). Later payments and renewals are always the regular catalog
// price. DB access goes through service-role rpc functions (migrations 20261204a, 20261205b, 20261212a).
//
// One row per user, and that row is reissued once it lapses unused (20261212a): a wheel that looks alive has
// to produce a usable offer. Before that change a short-lived offer that went unpaid was dead for good while
// the page kept inviting the spin, and the only way to be charged was the full list price. The window is ten
// minutes (owner, 14 Dec 2026: "wohi rakho", after a 24-hour window was tried and reverted the same day).
// What never comes back is a used offer, or a row for a user who has already paid: 20261212a rewrites a row
// only when it has lapsed and the user has no paid order.

import { PLAN_DEFINITIONS } from "@/lib/billing/quota";
import { AUTORENEW_PLANS } from "@/lib/billing/autorenewPlans";

/** The wheel slice the owner chose. Fixed on the server, never taken from the request. */
export const OFFER_PERCENT = 40;
/**
 * First-payment amount in paise. null = derive from OFFER_PERCENT with whole-rupee rounding for the plan
 * being ordered (owner, 5 Dec 2026: the 40% offer applies to the first period of EVERY plan - weekly 499
 * -> 299, monthly 799 -> 479, quarterly 1,799 -> 1,079). The earlier Rs 499 monthly pin (4 Dec) is superseded.
 */
export const OFFER_FIRST_PAYMENT_PAISE: number | null = null;
/**
 * How long a claimed offer can be used, in minutes. Ten minutes, which is what the owner settled on for the
 * second time on 14 Dec 2026: the 24-hour window he asked for that morning was reverted in the evening, and
 * when he saw a ten-minute countdown on his own screen he said "wohi rakho" - keep exactly that. The window
 * started at 10 minutes on 5 Dec, so this is the original value restored. public.issue_pricing_offer accepts
 * 1 to 1440 minutes (20261204a, kept in 20261212a), so no migration is needed at either end of that range.
 */
export const OFFER_MINUTES = 10;
/** Issue-time plan label stored on the row (the DB constraint allows only 'monthly'). The offer itself is
 *  percent-based and applies to the first period of any plan (owner, 5 Dec 2026). */
export const OFFER_PLAN_CODE = "monthly" as const;
/** Plans the offer can discount: the first period of any of the three paid plans. */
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

/** Whole-rupee discount (same rounding as the pricing page: round(799 * 0.6) = 479). Integer paise out. */
export function discountedPaise(
  regularPaise: number,
  percent: number,
  firstPaymentPaise: number | null = OFFER_FIRST_PAYMENT_PAISE,
): number {
  if (!Number.isInteger(regularPaise) || regularPaise <= 0) throw new Error("invalid regular price");
  if (!(ALLOWED_OFFER_PERCENTS as readonly number[]).includes(percent)) throw new Error("invalid offer percent");
  if (firstPaymentPaise !== null) {
    if (!Number.isInteger(firstPaymentPaise) || firstPaymentPaise < 100 || firstPaymentPaise >= regularPaise) {
      throw new Error("invalid first payment amount");
    }
    return firstPaymentPaise;
  }
  const rupees = Math.round((regularPaise / 100) * (100 - percent) / 100);
  return Math.max(100, rupees * 100);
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
    // The price a wheel buyer is shown is the discounted plan's amount, not the percentage applied to the catalogue
    // price (owner, 30 Dec 2026: the wheel says "40% off" as a label, and the amounts are 299 / 479 / 1,079). Only a
    // 40% row is the wheel: any other percent is a different offer and keeps the price its own percent names, so this
    // view cannot tell a 20% holder they pay 479.
    discountedPaise:
      row.percent === OFFER_PERCENT
        ? AUTORENEW_PLANS[OFFER_PLAN_CODE].discountedAmountPaise
        : discountedPaise(regular, row.percent),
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
 * Validate an offer for an order. Fail closed: any doubt refuses the order instead of charging the full price
 * for an offer the user was shown.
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
  let amountPaise: number;
  try {
    amountPaise = discountedPaise(pricing.amount_paise, row.percent);
  } catch {
    return { ok: false, code: "OFFER_INVALID", status: 409 };
  }
  return { ok: true, offerId: row.id, percent: row.percent, regularPaise: pricing.amount_paise, amountPaise };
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
