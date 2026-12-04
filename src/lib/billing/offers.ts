// Server-issued pricing-page offer: a percentage off the FIRST payment only (the Monthly one-time order).
// The server owns the percent and the expiry; the client only displays them. Later payments and renewals are
// always the regular catalog price. DB access goes through service-role rpc functions (migration 20261204a).

import { PLAN_DEFINITIONS } from "@/lib/billing/quota";

/** The wheel slice the owner chose. Fixed on the server, never taken from the request. */
export const OFFER_PERCENT = 40;
/**
 * Optional exact first-payment amount in paise. null = derive from OFFER_PERCENT with whole-rupee rounding.
 * Set this single value to pin the first payment (for example 47900 for Rs 479, or 49900 for Rs 499).
 * It must stay below the regular price; the Razorpay-side offer (subscription path) must be set to the same amount.
 */
export const OFFER_FIRST_PAYMENT_PAISE: number | null = null;
export const OFFER_MINUTES = 10;
export const OFFER_PLAN_CODE = "monthly" as const;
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
  percent: number;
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
    percent: row.percent,
    plan: OFFER_PLAN_CODE,
    issuedAt: row.issued_at,
    expiresAt: row.expires_at,
    serverNow: row.server_now,
    regularPaise: regular,
    discountedPaise: discountedPaise(regular, row.percent),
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
  if (pricing.type !== "plan" || pricing.code !== OFFER_PLAN_CODE) return { ok: false, code: "OFFER_PLAN_MISMATCH", status: 409 };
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
