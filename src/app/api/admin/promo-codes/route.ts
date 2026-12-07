import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { ALLOWED_OFFER_PERCENTS } from "@/lib/billing/offers";
import { generatePromoCode, normalizePromoCode } from "@/lib/billing/promoCodes";

export const runtime = "edge";

const FORBIDDEN = () => NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
const refuse = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRIES = 5;

// Lists the codes with how many orders used each (open = unpaid checkout in progress, paid = completed).
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) return FORBIDDEN();
  try {
    const db = getSupabaseAdmin();
    const { data: codes, error } = await db.from("promo_codes").select("id, code, percent, active, max_redemptions, note, created_at, updated_at").order("created_at", { ascending: true }).limit(200);
    if (error) return NextResponse.json({ ok: true, tableReady: false, rows: [] }, { headers: NO_STORE });
    const { data: orders } = await db.from("payment_orders").select("promo_code_id, status").not("promo_code_id", "is", null).in("status", ["created", "paid"]).limit(5000);
    const use = new Map<string, { open: number; paid: number }>();
    for (const o of (orders || []) as any[]) {
      const u = use.get(o.promo_code_id) || { open: 0, paid: 0 };
      if (o.status === "paid") u.paid++; else u.open++;
      use.set(o.promo_code_id, u);
    }
    const rows = ((codes || []) as any[]).map((c) => ({ ...c, open_orders: use.get(c.id)?.open ?? 0, paid_orders: use.get(c.id)?.paid ?? 0 }));
    return NextResponse.json({ ok: true, tableReady: true, rows }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load promo codes");
  }
}

function parseLimit(v: unknown): number | null | undefined {
  if (v === null || v === "" || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) && n > 0 && n <= 1_000_000 ? n : undefined;
}
function parseNote(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === "") return null;
  return typeof v === "string" && v.trim().length <= 200 ? v.trim() : undefined;
}

// Create. Body: { code?, percent?, maxRedemptions?, note? }. No code means a generated one. Audit-first, fail-closed.
export async function POST(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) return FORBIDDEN();
  try {
    const body = await req.json().catch(() => ({}));
    const percent = body?.percent === undefined ? 40 : Number(body.percent);
    if (!(ALLOWED_OFFER_PERCENTS as readonly number[]).includes(percent)) return refuse("Percent must be one of 10, 15, 20, 30, 40, 50", 400);
    const maxRedemptions = parseLimit(body?.maxRedemptions);
    if (maxRedemptions === undefined) return refuse("maxRedemptions must be a positive whole number or empty", 400);
    const note = parseNote(body?.note);
    if (note === undefined) return refuse("Note is too long (200 characters)", 400);
    let code: string | null = null;
    if (body?.code !== undefined && body?.code !== null && body?.code !== "") {
      code = normalizePromoCode(body.code);
      if (!code) return refuse("Code must be 4 to 24 characters: letters, digits or dash", 400);
    }
    const db = getSupabaseAdmin();
    for (let i = 0; i < MAX_TRIES; i++) {
      const useCode = code ?? generatePromoCode();
      const audited = await logAdminAction({ adminUserId: auth.user.id, action: "promo_code.create", targetType: "promo_code", targetId: useCode, metadata: { percent, maxRedemptions, note }, request: req });
      if (!audited) return refuse("Audit log unavailable; change refused", 503);
      const res = await db.from("promo_codes").insert({ code: useCode, percent, max_redemptions: maxRedemptions, note, created_by: auth.user.id }).select("id, code").single();
      if (!res.error) return NextResponse.json({ ok: true, id: res.data?.id, code: res.data?.code ?? useCode }, { headers: NO_STORE });
      if ((res.error as any).code === "23505") {
        if (code) return refuse("That code already exists", 409);
        continue; // generated name collided: try another
      }
      return refuse("Could not save (is the promo_codes table applied?)", 503);
    }
    return refuse("Could not generate a free code, try again", 503);
  } catch (err: any) {
    return adminError(req, err, "Failed to create promo code");
  }
}

// Change one code. Body: { id, code? (rename) | regenerate: true | active? | maxRedemptions? | note? }. Audit-first, fail-closed.
// A rename or regenerate keeps the row (and so its order history); the old text stops working at once.
export async function PATCH(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) return FORBIDDEN();
  try {
    const body = await req.json().catch(() => ({}));
    if (typeof body?.id !== "string" || !UUID_RE.test(body.id)) return refuse("A valid id is required", 400);
    const patch: Record<string, unknown> = {};
    if (body.regenerate === true && body.code !== undefined) return refuse("Choose rename or regenerate, not both", 400);
    if (body.regenerate !== true && body.code !== undefined) {
      const c = normalizePromoCode(body.code);
      if (!c) return refuse("Code must be 4 to 24 characters: letters, digits or dash", 400);
      patch.code = c;
    }
    if (body.active !== undefined) { if (typeof body.active !== "boolean") return refuse("active must be true or false", 400); patch.active = body.active; }
    if (body.maxRedemptions !== undefined) { const m = parseLimit(body.maxRedemptions); if (m === undefined) return refuse("maxRedemptions must be a positive whole number or empty", 400); patch.max_redemptions = m; }
    if (body.note !== undefined) { const n = parseNote(body.note); if (n === undefined) return refuse("Note is too long (200 characters)", 400); patch.note = n; }
    if (body.regenerate !== true && Object.keys(patch).length === 0) return refuse("Nothing to change", 400);

    const db = getSupabaseAdmin();
    const { data: cur, error: curErr } = await db.from("promo_codes").select("id, code, active").eq("id", body.id).maybeSingle();
    if (curErr) return refuse("Could not read the code (is the promo_codes table applied?)", 503);
    if (!cur) return refuse("Code not found", 404);
    for (let i = 0; i < MAX_TRIES; i++) {
      const next: Record<string, unknown> = {};
      for (const k of Object.keys(patch)) next[k] = patch[k];
      if (body.regenerate === true) next.code = generatePromoCode();
      const audited = await logAdminAction({ adminUserId: auth.user.id, action: body.regenerate === true ? "promo_code.regenerate" : "promo_code.update", targetType: "promo_code", targetId: cur.id, metadata: { from: cur.code, ...next }, request: req });
      if (!audited) return refuse("Audit log unavailable; change refused", 503);
      const res = await db.from("promo_codes").update({ code: next.code, active: next.active, max_redemptions: next.max_redemptions, note: next.note, updated_at: new Date().toISOString() }).eq("id", cur.id);
      if (!res.error) return NextResponse.json({ ok: true, id: cur.id, code: (next as any).code ?? cur.code }, { headers: NO_STORE });
      if ((res.error as any).code === "23505") {
        if (body.regenerate !== true) return refuse("That code already exists", 409);
        continue;
      }
      return refuse("Could not save", 503);
    }
    return refuse("Could not generate a free code, try again", 503);
  } catch (err: any) {
    return adminError(req, err, "Failed to update promo code");
  }
}
