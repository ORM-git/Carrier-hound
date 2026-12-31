import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

// Read-only payment receipt for one of the caller's own paid orders. Same auth, ownership, provider, mode and
// amount/currency rules as /verify, re-confirmed against Razorpay on every request. Never creates an order,
// never charges, never writes. Not a GST or tax invoice.
const baseLog = createLogger({ context: { route: "/api/billing/razorpay/receipt" } });

export const runtime = "edge";

async function getCloudflareEnv(deps?: any): Promise<Record<string, any> | undefined> {
  if (deps?.cfEnv) return deps.cfEnv;
  if (deps?.env) return deps.env;
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext?.();
    if (ctx?.env) return ctx.env as Record<string, any>;
  } catch {}
  try {
    const cfContext = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (cfContext?.env) return cfContext.env as Record<string, any>;
  } catch {}
  return undefined;
}

const fail = (status: number, code: string, error: string) =>
  NextResponse.json({ error, code }, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  try {
    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      return fail(503, "BILLING_DISABLED", "Billing is currently unavailable");
    }

    const authHeader = req.headers.get("authorization") || "";
    if (!authHeader.startsWith("Bearer ")) {
      return fail(401, "UNAUTHORIZED", "Missing or invalid authorization header");
    }
    const token = authHeader.replace("Bearer ", "").trim();

    let supabaseAdmin: any;
    if (deps.getSupabaseAdmin) {
      supabaseAdmin = deps.getSupabaseAdmin();
    } else {
      const supabaseUrl = getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", cfEnv) || getRuntimeEnv("SUPABASE_URL", cfEnv);
      const serviceRoleKey =
        getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv);
      if (!supabaseUrl || !serviceRoleKey) {
        const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "billing/receipt", cfEnv);
        return fail(503, empty?.code ?? "BILLING_CONFIG_MISSING", empty?.error ?? "Billing is currently unavailable");
      }
      supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    }

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    const keyId = getRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", cfEnv) || getRuntimeEnv("RAZORPAY_KEY_ID", cfEnv) || "";
    const keySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", cfEnv);
    const serverMode = getRazorpayKeyMode(keyId);
    if (!keySecret || serverMode === "unknown") {
      const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "billing/receipt", cfEnv);
      return fail(503, empty?.code ?? "RAZORPAY_NOT_CONFIGURED", empty?.error ?? "Payment provider is currently unavailable");
    }

    // Only the internal order id is read from the client; every other receipt field comes from the row or Razorpay.
    const id = new URL(req.url).searchParams.get("id")?.trim() || "";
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
        log.error("Razorpay order payments fetch failed", { status: res.status });
        return fail(502, "PROVIDER_VERIFICATION_FAILED", "Payment could not be confirmed with the provider");
      }
      const body = await res.json().catch(() => null);
      items = Array.isArray(body?.items) ? body.items : [];
    } catch {
      log.error("Network error during Razorpay order payments fetch");
      return fail(502, "PROVIDER_VERIFICATION_FAILED", "Payment could not be confirmed with the provider");
    }

    const captured = items.filter(
      (p) => p && p.status === "captured" && p.order_id === orderRow.provider_order_id
    );
    if (captured.length !== 1) {
      // 0: provider shows no capture; >1: more than one capture on one order, which needs support, not a receipt.
      log.warn("Receipt refused: captured payment count is not exactly one", { count: captured.length });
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
      log.warn("Receipt refused: provider payment does not match the order");
      return fail(409, "PAYMENT_MISMATCH", "Payment could not be confirmed for a receipt");
    }

    return NextResponse.json(
      {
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
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    return fail(500, "INTERNAL_ERROR", "Internal server error");
  }
}
