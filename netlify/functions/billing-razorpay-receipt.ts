import { createClient } from "@supabase/supabase-js";
import { emptyEnv } from "../../src/lib/api/envCheck";
import { getRazorpayKeyMode } from "../../src/lib/billing/mode";
import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { safeLog } from "./_logger";

// Netlify mirror of src/app/api/billing/razorpay/receipt/route.ts. Read-only payment receipt for one of the
// caller's own paid orders: same auth, ownership, provider, mode, captured-payment and amount/currency rules,
// re-confirmed against Razorpay on every request. Never creates an order, never charges, never writes.
// Not a GST or tax invoice.

const CORS_OPTIONS = {
  allowedMethods: "GET, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export interface BillingReceiptDeps {
  getSupabaseAdmin?: () => any;
  fetchFn?: typeof fetch;
}

function getDefaultSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-receipt")?.error ?? "Supabase service configuration missing");
  }
  return createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
}

export function createHandler(deps: BillingReceiptDeps = {}) {
  const adminGetter = deps.getSupabaseAdmin || getDefaultSupabaseAdmin;

  return async function handler(event: any) {
    const preflight = handleCorsPreflight(event, CORS_OPTIONS);
    if (preflight) return preflight;

    const headers = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...buildCorsHeaders(event, CORS_OPTIONS),
    };
    const fail = (statusCode: number, code: string, error: string) => ({
      statusCode,
      headers,
      body: JSON.stringify({ error, code }),
    });

    if (event.httpMethod !== "GET") {
      return { statusCode: 405, headers, body: JSON.stringify({ error: "Method not allowed" }) };
    }

    try {
      if (process.env.NEXT_PUBLIC_BILLING_ENABLED !== "true") {
        return fail(503, "BILLING_DISABLED", "Billing is currently unavailable");
      }

      const authHeader = event.headers?.authorization || event.headers?.Authorization || "";
      if (!authHeader.startsWith("Bearer ")) {
        return fail(401, "UNAUTHORIZED", "Missing or invalid authorization header");
      }
      const token = authHeader.replace("Bearer ", "").trim();

      let supabaseAdmin: any;
      try {
        supabaseAdmin = adminGetter();
      } catch (err: any) {
        safeLog.error("[Netlify /billing-razorpay-receipt] Admin init error:", err);
        const empty = (deps.getSupabaseAdmin ? null : emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-receipt"));
        return fail(503, empty?.code ?? "BILLING_CONFIG_MISSING", empty?.error ?? "Billing is currently unavailable");
      }

      const {
        data: { user },
        error: userError,
      } = await supabaseAdmin.auth.getUser(token);
      if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

      const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || "";
      const keySecret = process.env.RAZORPAY_KEY_SECRET;
      const serverMode = getRazorpayKeyMode(keyId);
      if (!keySecret || serverMode === "unknown") {
        const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "Netlify /billing-razorpay-receipt");
        return fail(503, empty?.code ?? "RAZORPAY_NOT_CONFIGURED", empty?.error ?? "Payment provider is currently unavailable");
      }

      // Only the internal order id is read from the client; every other receipt field comes from the row or Razorpay.
      const rawId = event.queryStringParameters?.id;
      const id = (typeof rawId === "string" ? rawId : "").trim();
      if (!id || id.length > 64) return fail(400, "INVALID_ORDER_ID", "A payment order id is required");

      const { data: orderRow, error: orderErr } = await supabaseAdmin
        .from("payment_orders")
        .select("id, provider, mode, provider_order_id, plan_code, addon_code, amount_paise, currency, status, paid_at")
        .eq("id", id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (orderErr || !orderRow) return fail(404, "ORDER_NOT_FOUND", "Payment order not found");

      if (orderRow.provider && orderRow.provider !== "razorpay") {
        return fail(400, "INVALID_PROVIDER", "Invalid payment provider");
      }
      const orderMode = orderRow.mode || (orderRow.provider_order_id?.startsWith("order_test_") ? "test" : "live");
      if (orderMode !== serverMode) return fail(400, "MODE_MISMATCH", "Order mode does not match this environment");
      if (orderRow.status !== "paid") return fail(409, "ORDER_NOT_PAID", "A receipt is only available for paid orders");
      if (!orderRow.provider_order_id || (!orderRow.plan_code && !orderRow.addon_code)) {
        return fail(409, "INVALID_ORDER_STATE", "Order record is incomplete");
      }

      // payment_orders stores no payment id, so the payment is found through its Razorpay order.
      let items: any[];
      try {
        const res = await (deps.fetchFn || fetch)(
          `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderRow.provider_order_id)}/payments`,
          { method: "GET", headers: { Authorization: `Basic ${btoa(`${keyId}:${keySecret}`)}` } }
        );
        if (!res.ok) {
          safeLog.error(`[Netlify /billing-razorpay-receipt] Razorpay order payments fetch failed, status ${res.status}`);
          return fail(502, "PROVIDER_VERIFICATION_FAILED", "Payment could not be confirmed with the provider");
        }
        const body = await res.json().catch(() => null);
        items = Array.isArray(body?.items) ? body.items : [];
      } catch {
        safeLog.error("[Netlify /billing-razorpay-receipt] Network error during Razorpay order payments fetch");
        return fail(502, "PROVIDER_VERIFICATION_FAILED", "Payment could not be confirmed with the provider");
      }

      const captured = items.filter(
        (p) => p && p.status === "captured" && p.order_id === orderRow.provider_order_id
      );
      if (captured.length !== 1) {
        // 0: provider shows no capture; >1: more than one capture on one order, which needs support, not a receipt.
        safeLog.warn(`[Netlify /billing-razorpay-receipt] Receipt refused: captured payment count is ${captured.length}`);
        return fail(409, "PAYMENT_NOT_CONFIRMED", "Payment could not be confirmed for a receipt");
      }
      const payment = captured[0];
      const paymentId = typeof payment.id === "string" ? payment.id.trim() : "";
      const amount = Number(payment.amount);
      const currency = typeof payment.currency === "string" ? payment.currency.trim().toUpperCase() : "";
      const expectedCurrency = (orderRow.currency || "INR").trim().toUpperCase();
      if (
        !paymentId ||
        payment.amount == null ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        amount !== Number(orderRow.amount_paise) ||
        currency !== expectedCurrency
      ) {
        safeLog.warn("[Netlify /billing-razorpay-receipt] Receipt refused: provider payment does not match the order");
        return fail(409, "PAYMENT_MISMATCH", "Payment could not be confirmed for a receipt");
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          receipt: {
            title: "Payment receipt",
            order_reference: orderRow.provider_order_id,
            provider_payment_id: paymentId,
            item: orderRow.plan_code ? { type: "plan", code: orderRow.plan_code } : { type: "addon", code: orderRow.addon_code },
            amount_paise: amount,
            currency,
            paid_at: orderRow.paid_at,
            mode: serverMode,
            status: "paid",
          },
        }),
      };
    } catch (err: any) {
      safeLog.error("[Netlify /billing-razorpay-receipt] Unexpected error:", err);
      return fail(500, "INTERNAL_ERROR", "Internal server error");
    }
  };
}

export const handler = createHandler();
