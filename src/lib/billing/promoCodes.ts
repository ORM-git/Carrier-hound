// Typed promo codes (owner, 7 Dec 2026): percent off the FIRST payment of any of the three plans, once per user per
// code, no expiry. The server owns the percent and the price; the client only sends the code text and the plan.
// A promo code and the spin offer are alternatives and are never stacked. DB: migration 20261207c_promo_codes.sql.
import { OFFER_PLAN_CODES, discountedPaise } from "@/lib/billing/offers";

export const PROMO_CODE_RE = /^[A-Z0-9-]{4,24}$/;
/** No 0/O/1/I so a code read aloud or typed from a screenshot is not mistyped. */
const NAME_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Trim, upper-case, drop inner spaces. Returns null when the text cannot be a code. */
export function normalizePromoCode(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s+/g, "").toUpperCase();
  return PROMO_CODE_RE.test(t) ? t : null;
}

/** A fresh random code like CM-K9NDALGB (8 random characters, about 40 bits). */
export function generatePromoCode(prefix = "CM"): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += NAME_ALPHABET[bytes[i] % NAME_ALPHABET.length];
  return `${prefix}-${s}`;
}

export interface PromoRow { id: string; code: string; percent: number; active: boolean; max_redemptions: number | null }

export type PromoFailCode =
  | "PROMO_INVALID" | "PROMO_PLAN_MISMATCH" | "PROMO_FIRST_PAYMENT_ONLY" | "PROMO_EXHAUSTED" | "PROMO_ORDER_PENDING" | "PROMO_UNAVAILABLE";

export type PromoCheck =
  | { ok: true; promoId: string; percent: number; regularPaise: number; amountPaise: number;
      /** The row's total-use cap, so a caller that grants can name the limit it is counting against. */
      maxRedemptions: number | null;
      /** This user's own unpaid order that already uses the code, if any (the route reuses it for the same plan). */
      openOrder: { provider_order_id: string | null; amount_paise: number | null; currency: string | null; mode: string | null; plan_code: string | null } | null }
  | { ok: false; code: PromoFailCode; status: number };

/**
 * Validate a typed code for an order. Fail closed: any read error or doubt refuses (the user can still pay the
 * regular price). Unknown, disabled and malformed codes all return the same PROMO_INVALID so codes cannot be probed.
 */
export async function validatePromoForOrder(
  supabaseAdmin: any,
  userId: string,
  rawCode: unknown,
  pricing: { type: string; code: string; amount_paise: number },
): Promise<PromoCheck> {
  // First payment only. Checked before the code is looked up so a real code and a fake one answer the same
  // for a user who already paid.
  const { data: paid, error: paidErr } = await supabaseAdmin
    .from("payment_orders").select("id").eq("user_id", userId).eq("status", "paid").limit(1);
  if (paidErr) return { ok: false, code: "PROMO_UNAVAILABLE", status: 503 };
  if (Array.isArray(paid) ? paid.length > 0 : Boolean(paid)) return { ok: false, code: "PROMO_FIRST_PAYMENT_ONLY", status: 409 };

  const code = normalizePromoCode(rawCode);
  if (!code) return { ok: false, code: "PROMO_INVALID", status: 422 };
  if (pricing.type !== "plan" || !(OFFER_PLAN_CODES as readonly string[]).includes(pricing.code)) {
    return { ok: false, code: "PROMO_PLAN_MISMATCH", status: 409 };
  }
  const { data: promo, error: promoErr } = await supabaseAdmin
    .from("promo_codes").select("id, code, percent, active, max_redemptions").eq("code", code).maybeSingle();
  if (promoErr) return { ok: false, code: "PROMO_UNAVAILABLE", status: 503 };
  if (!promo || promo.active !== true) return { ok: false, code: "PROMO_INVALID", status: 422 };
  const row = promo as PromoRow;

  // One open promo order per user (the DB index allows only one, across all codes). It can be resumed only with
  // the same code; any other code waits until that order is paid or fails.
  const { data: mineRows, error: mineErr } = await supabaseAdmin
    .from("payment_orders").select("promo_code_id, provider_order_id, amount_paise, currency, mode, plan_code, status")
    .eq("user_id", userId).in("status", ["created", "paid"]).limit(50);
  if (mineErr) return { ok: false, code: "PROMO_UNAVAILABLE", status: 503 };
  const mine = (Array.isArray(mineRows) ? mineRows : mineRows ? [mineRows] : []).filter((r: any) => r.promo_code_id);
  const own = mine[0];
  if (own && own.promo_code_id !== row.id) return { ok: false, code: "PROMO_ORDER_PENDING", status: 409 };
  if (own && own.status === "paid") return { ok: false, code: "PROMO_FIRST_PAYMENT_ONLY", status: 409 };

  // Optional cap on total uses (counts open and paid orders). Checked here, not a DB guarantee (see PR notes).
  if (!own && row.max_redemptions !== null) {
    const { count, error: cntErr } = await supabaseAdmin
      .from("payment_orders").select("id", { count: "exact", head: true }).eq("promo_code_id", row.id).in("status", ["created", "paid"]);
    if (cntErr || typeof count !== "number") return { ok: false, code: "PROMO_UNAVAILABLE", status: 503 };
    if (count >= row.max_redemptions) return { ok: false, code: "PROMO_EXHAUSTED", status: 409 };
  }

  // A full grant is not a discount. discountedPaise() deliberately refuses any percent outside
  // ALLOWED_OFFER_PERCENTS and floors its result at 100 paise, so a 100% code must never reach it: it is priced
  // at exactly zero here and redeemed without a payment (owner, 18 Dec). The shared percent list stays as it is,
  // so the spin offer and every paid path can never produce a zero charge.
  let amountPaise: number;
  if (row.percent >= 100) {
    amountPaise = 0;
  } else {
    try { amountPaise = discountedPaise(pricing.amount_paise, row.percent); } catch { return { ok: false, code: "PROMO_INVALID", status: 422 }; }
  }
  return { ok: true, promoId: row.id, percent: row.percent, regularPaise: pricing.amount_paise, amountPaise, maxRedemptions: row.max_redemptions ?? null, openOrder: own ? { provider_order_id: own.provider_order_id ?? null, amount_paise: own.amount_paise ?? null, currency: own.currency ?? null, mode: own.mode ?? null, plan_code: own.plan_code ?? null } : null };
}
