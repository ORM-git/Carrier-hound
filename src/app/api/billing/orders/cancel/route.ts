import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { ensureMandateNotChargeable } from "@/lib/billing/pendingMandate";
import { createLogger } from "@/lib/observability/logger";

/**
 * Retire one of the reader's own unconfirmed orders.
 *
 * Live, 20 Dec 2026: the pricing page told a reader "Do not pay again while we check this one" and gave them nothing
 * to do about it. The notice is read-only by design (main's 20 Dec call: an old unconfirmed order is usually dead, and
 * blocking a reader who wants to pay is worse than a rare refundable duplicate), so the missing half was the reader's
 * own choice - to clear an order they started and walked away from.
 *
 * `expired` is the value, not `cancelled`: the table's CHECK allows ('created','paid','failed','expired'), and nothing
 * was ever charged, so the order is retired rather than failed. `failed` means a gateway attempt failed, which is a
 * different fact. This route is the first writer of `expired` on payment_orders; no cleanup retires stale rows today.
 *
 * Only the reader's own `created` row can move. A paid order is not cancellable here (that is a refund, a different
 * decision with money in it), and another account's order is not addressable at all.
 *
 * Two callers, two identifiers (23 Dec 2026). The pricing notice holds the row id it read from `payment_orders`, and
 * the checkout client holds only the provider's order id: /api/billing/razorpay/order answers with Razorpay's id and
 * never ours. So either id is accepted, and both paths are scoped to the caller and to `status = 'created'`, which is
 * what keeps "addressable" meaning "my own unconfirmed order" whichever id arrives.
 */
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/billing/orders/cancel" } });

/** The row id is a uuid. Any other text makes the database refuse the statement, which is not a failed cancel. */
const ROW_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every answer here is private to one reader and changes state: never stored, at the edge or in the browser. */
const NO_STORE = { "Cache-Control": "no-store" };
const json = (body: any, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function POST(request: Request) {
  const deps = (request as any).__testDeps || {};
  // getRuntimeEnv already reads process.env and the Cloudflare request context, so only the test override is needed here.
  const env = deps.cfEnv || deps.env;
  const url = getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", env);
  const serviceKey = getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", env) || getRuntimeEnv("SUPABASE_SERVICE_KEY", env);
  if (!url || !serviceKey) {
    return json({ error: "Billing is not configured", code: "NOT_CONFIGURED" }, 503);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const orderId = typeof body?.orderId === "string" ? body.orderId.trim() : "";
  const providerOrderId = typeof body?.providerOrderId === "string" ? body.providerOrderId.trim() : "";
  if (!orderId && !providerOrderId) {
    return json({ error: "Which order?", code: "ORDER_ID_REQUIRED" }, 400);
  }
  if (orderId.length > 64 || providerOrderId.length > 64) {
    return json({ error: "Which order?", code: "ORDER_ID_REQUIRED" }, 400);
  }

  const bearer = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!bearer) {
    return json({ error: "Sign in first", code: "NOT_AUTHENTICATED" }, 401);
  }

  const supabaseAdmin = createClient(url, serviceKey);
  const { data: userData, error: userError } = await supabaseAdmin.auth.getUser(bearer);
  const user = userData?.user;
  if (userError || !user?.id) {
    return json({ error: "Sign in first", code: "NOT_AUTHENTICATED" }, 401);
  }

  if (orderId && !ROW_ID.test(orderId)) {
    // No row can carry this id, so nothing is closed by it: the same answer as an id that is not this reader's. Without
    // this the pre-read sends the text to Postgres, 22P02 comes back as a lookup error and the reader gets a blind 503
    // for an id that could never have matched anything (#4336's finding, carried here because this branch reads first).
    return json({ error: "That order is already closed.", code: "NOTHING_TO_CANCEL" }, 404);
  }

  // Read the row BEFORE closing it (30 Dec 2026). A subscription checkout's row carries a Razorpay mandate
  // (`provider_order_id` = `sub_...`), and the mandate - not our row - is what can be charged. Closing the row first is
  // how a cancelled subscription checkout left a payable mandate behind: the reader could cancel, start again, and end
  // up with two mandates that could both be charged, while this table said one of them was closed.
  let lookup = supabaseAdmin
    .from("payment_orders")
    .select("id, provider, provider_order_id, status, mode");
  lookup = orderId ? lookup.eq("id", orderId) : lookup.eq("provider_order_id", providerOrderId);
  const { data: existing, error: lookupError } = await lookup.eq("user_id", user.id).maybeSingle();
  if (lookupError) {
    log.error("order cancel: lookup failed", { error: String((lookupError as any)?.message || lookupError) });
    return json({ error: "Could not cancel that order", code: "CANCEL_FAILED" }, 503);
  }

  /** A Razorpay subscription id is the mandate; anything else on this table is a one-time order. */
  const isMandate = (providerOrderId: string | null | undefined) =>
    typeof providerOrderId === "string" && providerOrderId.startsWith("sub_");
  const gateway = () => {
    const keyId = getRuntimeEnv("RAZORPAY_KEY_ID", env);
    const keySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", env);
    if (!keyId || !keySecret) return null;
    return { keyId, keySecret, fetchFn: (deps as any).fetchFn || fetch };
  };

  if (!existing || existing.status !== "created") {
    // A repeat cancel (or an order that was never this reader's) moves nothing. It still confirms the mandate cannot
    // charge when the row is one of ours and already retired: a first cancel that died between Razorpay and the update
    // leaves the row `expired` with a live mandate, and this is the only call that will ever look at it again.
    if (existing && existing.status === "expired" && isMandate(existing.provider_order_id)) {
      const gw = gateway();
      if (gw) await ensureMandateNotChargeable(String(existing.provider_order_id), gw);
    }
    return json({ error: "That order is already closed.", code: "NOTHING_TO_CANCEL" }, 404);
  }

  if (isMandate(existing.provider_order_id)) {
    const gw = gateway();
    if (!gw) {
      // No keys: nothing can be confirmed, so nothing is closed. The row stays `created` and the reader can retry,
      // which is the same answer this route gives when the gateway refuses.
      return json({ error: "Could not cancel that order", code: "CANCEL_FAILED" }, 503);
    }
    const retired = await ensureMandateNotChargeable(String(existing.provider_order_id), gw);
    if (!retired) {
      // Razorpay did not confirm the mandate is dead. Closing our row here is what orphans it, so the row stays.
      log.error("order cancel: mandate not retired at Razorpay", { providerOrderId: existing.provider_order_id });
      return json({ error: "Could not cancel that order", code: "CANCEL_FAILED" }, 503);
    }
  }

  let retire = supabaseAdmin
    .from("payment_orders")
    .update({ status: "expired", updated_at: new Date().toISOString() });
  retire = orderId ? retire.eq("id", orderId) : retire.eq("provider_order_id", providerOrderId);
  const { data, error } = await retire
    .eq("user_id", user.id)
    .eq("status", "created")
    .select("id");

  if (error) {
    log.error("order cancel: update failed", { error: String((error as any)?.message || error) });
    return json({ error: "Could not cancel that order", code: "CANCEL_FAILED" }, 503);
  }

  const cancelled = Array.isArray(data) && data.length > 0;
  if (!cancelled) {
    // Nothing moved: the order is paid, already retired, or not this reader's. Same answer for all three, because
    // telling a caller which one would say whether an id belongs to somebody else.
    // The canonical error shape (docs/error-shape.md): a string `error` plus a machine `code`. The earlier body was
    // { cancelled, code }, which the error-shape guard rejects and a client cannot print.
    return json({ error: "That order is already closed.", code: "NOTHING_TO_CANCEL" }, 404);
  }
  return json({ cancelled: true });
}
