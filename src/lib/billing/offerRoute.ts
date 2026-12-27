import { getOffer, issueOffer, toOfferView, type OfferView } from "@/lib/billing/offers";

export type OfferResult = { ok: true; offer: OfferView | null } | { ok: false };

/** Read the caller's offer, or null when none was issued. */
export async function readOffer(supabaseAdmin: any, userId: string): Promise<OfferResult> {
  const r = await getOffer(supabaseAdmin, userId);
  if (!r.ok) return { ok: false };
  return { ok: true, offer: r.row ? toOfferView(r.row) : null };
}

/** Issue the caller's single offer (idempotent) and return its current state. */
export async function getIssuedOrExistingOffer(supabaseAdmin: any, userId: string): Promise<OfferResult> {
  const r = await issueOffer(supabaseAdmin, userId);
  if (!r.ok) return { ok: false };
  return { ok: true, offer: r.row ? toOfferView(r.row) : null };
}
