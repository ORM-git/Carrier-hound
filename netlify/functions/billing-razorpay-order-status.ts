import { createClient } from "@supabase/supabase-js";
import { normalizePlanCode, PLAN_DEFINITIONS } from "../../src/lib/billing/quota";
import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { safeLog } from "./_logger";

// Netlify mirror of src/app/api/billing/razorpay/order-status/route.ts. Read-only status of ONE of the caller's
// own payment orders, by the provider order id the checkout already holds, so the pending panel can see that the
// webhook granted the plan without depending on verify's response. Never creates an order, never charges,
// never writes.
//
// NOT REACHABLE IN PRODUCTION: the live host is Cloudflare Pages, where netlify.toml is not in force, so no file
// in this directory executes. This one exists to satisfy netlifyBillingReceipt's parity guard ("every Next billing
// route has a Netlify function and a forced redirect"), and it must stay identical to the Next route:
// orderStatus.test.ts runs the same cases through both.

const CORS_OPTIONS = {
  allowedMethods: "GET, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export interface BillingOrderStatusDeps {
  getSupabaseAdmin?: () => any;
}

function getDefaultSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!supabaseUrl || !serviceKey) {
    throw new Error("Supabase service configuration missing");
  }
  return createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
}

function planNameFor(planId?: string | null): string | null {
  const code = normalizePlanCode(planId);
  if (code) return PLAN_DEFINITIONS[code].name;
  return planId ? "Pro" : null;
}

export function createHandler(deps: BillingOrderStatusDeps = {}) {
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
    const ok = (body: Record<string, any>) => ({
      statusCode: 200,
      headers,
      body: JSON.stringify(body),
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
        safeLog.error("[Netlify /billing-razorpay-order-status] Admin init error:", err);
        return fail(503, "BILLING_CONFIG_MISSING", "Billing is currently unavailable");
      }

      const {
        data: { user },
        error: userError,
      } = await supabaseAdmin.auth.getUser(token);
      if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

      // The provider order id, as handed to the checkout; never an amount, a plan or a user id from the client.
      const rawId = event.queryStringParameters?.id;
      const orderId = (typeof rawId === "string" ? rawId : "").trim();
      if (!orderId || orderId.length > 64) return fail(400, "INVALID_ORDER_ID", "A payment order id is required");

      const { data: orderRow, error: orderErr } = await supabaseAdmin
        .from("payment_orders")
        .select("id, provider_order_id, plan_code, addon_code, status, paid_at")
        .eq("provider_order_id", orderId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (orderErr || !orderRow) return fail(404, "ORDER_NOT_FOUND", "Payment order not found");

      if (orderRow.status !== "paid") {
        return ok({ status: orderRow.status, paid: false });
      }

      // Paid. The plan name and the end date come from the subscription the grant wrote.
      let planId: string | null = orderRow.plan_code || null;
      let periodEnd: string | null = null;
      try {
        const { data: sub } = await supabaseAdmin
          .from("subscriptions")
          .select("plan_id, current_period_end, status")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (sub?.plan_id) planId = sub.plan_id;
        periodEnd = sub?.current_period_end || null;
      } catch (err) {
        // A missing subscription row must not hide the paid order: the order status is still the answer.
        safeLog.warn("[Netlify /billing-razorpay-order-status] Order paid but subscription read failed", err);
      }

      return ok({
        status: "paid",
        paid: true,
        planName: planNameFor(planId),
        planCode: orderRow.plan_code || null,
        addonCode: orderRow.addon_code || null,
        paidAt: orderRow.paid_at || null,
        periodEnd,
      });
    } catch (err: any) {
      safeLog.error("[Netlify /billing-razorpay-order-status] Order status check failed", err);
      return fail(500, "STATUS_CHECK_FAILED", "Could not check the payment status");
    }
  };
}
