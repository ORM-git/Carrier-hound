import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { normalizePlanCode, PLAN_DEFINITIONS } from "@/lib/billing/quota";
import { createLogger } from "@/lib/observability/logger";

// Read-only status of ONE of the caller's own payment orders, by the Razorpay order id the checkout already
// holds. It exists so the pending panel can stop depending on verify alone: the webhook is what grants the
// plan, and this is how the panel can see that without waiting for a verify response.
//
// The ORDER is the fact, not the entitlement: entitlement can lag a grant, and a panel that flickers between
// Free and Pro is worse than one that waits. Never creates an order, never charges, never writes.
const baseLog = createLogger({ context: { route: "/api/billing/razorpay/order-status" } });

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

function planNameFor(planId?: string | null): string | null {
  const code = normalizePlanCode(planId);
  if (code) return PLAN_DEFINITIONS[code].name;
  return planId ? "Pro" : null;
}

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
        return fail(503, "BILLING_CONFIG_MISSING", "Billing is currently unavailable");
      }
      supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
    }

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    // The provider order id, as handed to the checkout; never an amount, a plan or a user id from the client.
    const orderId = new URL(req.url).searchParams.get("id")?.trim() || "";
    if (!orderId || orderId.length > 64) return fail(400, "INVALID_ORDER_ID", "A payment order id is required");

    const { data: orderRow, error: orderErr } = await supabaseAdmin
      .from("payment_orders")
      .select("id, provider_order_id, plan_code, addon_code, status, paid_at")
      .eq("provider_order_id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (orderErr || !orderRow) return fail(404, "ORDER_NOT_FOUND", "Payment order not found");

    if (orderRow.status !== "paid") {
      return NextResponse.json(
        { status: orderRow.status, paid: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // Paid. The plan name and the end date come from the subscription the grant wrote, so the panel can name
    // what the user now has without deriving anything from a price.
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
      log.warn("Order paid but subscription read failed", { error: String((err as any)?.message || err) });
    }

    return NextResponse.json(
      {
        status: "paid",
        paid: true,
        planName: planNameFor(planId),
        planCode: orderRow.plan_code || null,
        addonCode: orderRow.addon_code || null,
        paidAt: orderRow.paid_at || null,
        periodEnd,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    log.error("Order status check failed", { error: String(err?.message || err) });
    return fail(500, "STATUS_CHECK_FAILED", "Could not check the payment status");
  }
}
