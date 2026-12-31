import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { resolveOrderPricing } from "@/lib/billing/quota";
import { validatePromoForOrder } from "@/lib/billing/promoCodes";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

// Full-grant promo codes (owner, 18 Dec 2026): a code at 100% off grants Pro with no payment screen.
//
// Razorpay cannot take a zero-amount order, so this route never calls the gateway. It writes the same
// payment_orders row a paid checkout writes - amount_paise 0, the code attached, the mode stamped - and then
// fulfils it through the same RPC a paid order goes through. That keeps two things true at once: the account
// looks like a paying Pro account everywhere else (entitlement is read from subscriptions, exactly as after a
// payment), and the row itself is the record of who was granted access, with which code, and when.
//
// It refuses any code that is not a full grant. A discounted code is still redeemed at checkout, where the
// amount is real and Razorpay does the work.
const baseLog = createLogger({ context: { route: "/api/billing/promo/redeem" } });

export const runtime = "edge";

const HEADERS = { "Cache-Control": "no-store" };
const fail = (status: number, code: string, error: string, extra?: Record<string, string>) =>
  NextResponse.json({ error, code }, { status, headers: { ...HEADERS, ...extra } });

async function getCloudflareEnv(deps?: any): Promise<Record<string, any> | undefined> {
  if (deps?.cfEnv) return deps.cfEnv;
  if (deps?.env) return deps.env;
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext?.();
    if (ctx?.env) return ctx.env as Record<string, any>;
  } catch {}
  return undefined;
}

async function handle(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  try {
    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      return fail(503, "BILLING_DISABLED", "Billing is currently unavailable");
    }
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return fail(401, "UNAUTHORIZED", "Missing or invalid authorization header");
    }
    const token = authHeader.replace("Bearer ", "").trim();

    let supabaseAdmin: any;
    if (deps.getSupabaseAdmin) {
      supabaseAdmin = deps.getSupabaseAdmin();
    } else {
      const url = getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", cfEnv) || getRuntimeEnv("SUPABASE_URL", cfEnv);
      const key = getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv);
      if (!url || !key) {
        const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "billing/promo/redeem", cfEnv);
        return fail(500, empty?.code ?? "CONFIG", empty?.error ?? "Supabase service configuration missing");
      }
      supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
    }

    const { data: { user } = { user: null }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    // Same guard shape as the promo check: a handful of attempts a minute, fail closed. Redeeming is a write,
    // so the window is tighter than the read-only check's.
    const limiter = deps.checkRateLimit || checkSharedRateLimitStrict;
    for (const [suffix, max, win] of [["m", 5, 60], ["h", 20, 3600]] as const) {
      const rl = await limiter(`promo_redeem_${suffix}:user:${user.id}`, max, win, { env: cfEnv });
      if (!rl.allowed) {
        if (rl.source === "unavailable") {
          return fail(503, "RATE_LIMIT_UNAVAILABLE", "Temporarily unavailable. Please try again shortly.", { "Retry-After": "30" });
        }
        return fail(429, "RATE_LIMITED", "Too many attempts. Please wait a bit.", { "Retry-After": String(Math.max(1, Math.ceil(rl.retryAfter || 0))) });
      }
    }

    const body = await req.json().catch(() => ({}));
    const pricing = resolveOrderPricing({ planCode: typeof body?.planCode === "string" ? body.planCode : "monthly" });
    if (!pricing) return fail(400, "INVALID_PLAN", "Invalid plan");
    if (pricing.type !== "plan") return fail(409, "PROMO_PLAN_MISMATCH", "This promo code cannot be applied");

    // The one validator every promo path uses: first payment only, one open promo order per user, the row's cap.
    const check = await validatePromoForOrder(supabaseAdmin, user.id, body?.code, pricing);
    if (!check.ok) return fail(check.status, check.code, "This promo code cannot be applied");
    if (check.percent !== 100 || check.amountPaise !== 0) {
      // Anything below 100% is a real amount and belongs at checkout, where Razorpay collects it.
      return fail(409, "PROMO_NOT_FULL", "This code is applied at checkout, not redeemed here");
    }

    const mode: "live" | "test" = getRuntimeEnv("RAZORPAY_MODE", cfEnv) === "test" ? "test" : "live";
    // A retry after a fulfilment that failed mid-way reuses the order the reader already has, rather than
    // colliding with the one-promo-order-per-user index.
    const providerOrderId =
      check.openOrder?.provider_order_id || `promo_${check.promoId}_${crypto.randomUUID()}`;

    if (!check.openOrder?.provider_order_id) {
      const insert = await supabaseAdmin
        .from("payment_orders")
        .insert({
          user_id: user.id,
          provider: "promo",
          provider_order_id: providerOrderId,
          plan_code: pricing.code,
          amount_paise: 0,
          currency: pricing.currency,
          status: "created",
          promo_code_id: check.promoId,
          mode,
        })
        .select("id")
        .maybeSingle();
      if (insert.error) {
        // 23505 on payment_orders_one_promo_order_per_user: this account already used a promo order.
        const already = insert.error.code === "23505";
        log.warn("promo redeem order insert failed", { already });
        return fail(
          already ? 409 : 500,
          already ? "PROMO_FIRST_PAYMENT_ONLY" : "ORDER_WRITE_FAILED",
          "This promo code cannot be applied",
        );
      }
    }

    // Cap, checked with the row already written and before anything is granted: the count in
    // validatePromoForOrder is a read, so two redemptions in the same instant can both pass it. Counting here
    // means an over-cap request is refused before the grant exists - two simultaneous redemptions both refuse,
    // which is over-strict and safe, rather than both granting, which is over-cap and free. A hard database cap
    // would still need its own constraint; this change does not add one.
    if (typeof check.maxRedemptions === "number") {
      const { count } = await supabaseAdmin
        .from("payment_orders")
        .select("id", { count: "exact", head: true })
        .eq("promo_code_id", check.promoId)
        .in("status", ["created", "paid"]);
      if (typeof count === "number" && count > check.maxRedemptions) {
        await supabaseAdmin
          .from("payment_orders")
          .update({ status: "failed" })
          .eq("provider_order_id", providerOrderId)
          .eq("user_id", user.id)
          .eq("status", "created");
        log.warn("promo redeem over cap", { count, cap: check.maxRedemptions });
        return fail(409, "PROMO_EXHAUSTED", "This code has been fully claimed");
      }
    }

    // The row is the authority for the grant, so the grant is the RPC and nothing else: same subscriptions
    // write a paid order makes, with paid_at stamped on this row.
    const fulfil = await supabaseAdmin.rpc("fulfil_payment_order", {
      p_provider_order_id: providerOrderId,
      p_user_id: user.id,
      p_expected_mode: mode,
    });
    const result = fulfil?.data as { success?: boolean; code?: string } | null;
    if (fulfil?.error || !result || result.success !== true) {
      // Leave no half-grant and no order holding the code: a created row is freed so the reader can try again.
      await supabaseAdmin
        .from("payment_orders")
        .update({ status: "failed" })
        .eq("provider_order_id", providerOrderId)
        .eq("user_id", user.id)
        .eq("status", "created");
      // No answer is not a refusal: the grant can commit and its reply still be lost. The update above waits for a
      // grant still in flight and cannot touch a paid row, so a row that reads paid now was granted. Saying it
      // failed would send the reader to a retry that answers "first payment only" while they are already Pro.
      if (!result) {
        const { data: settled } = await supabaseAdmin
          .from("payment_orders")
          .select("status")
          .eq("provider_order_id", providerOrderId)
          .eq("user_id", user.id)
          .maybeSingle();
        if (settled?.status === "paid") {
          log.warn("promo redeem reply lost after the grant", { dbCode: fulfil?.error?.code ?? null });
          return NextResponse.json(
            { granted: true, plan: pricing.code, percent: check.percent },
            { status: 200, headers: HEADERS },
          );
        }
      }
      // A valid code can reach this point and still fail in the database: the function refuses the order, or a
      // constraint rejects the grant row. Log what the database actually said - the code and the message, which
      // names the constraint - so a grant failure is never an anonymous "unknown" again, and answer that the
      // grant failed. The code itself was accepted; saying it cannot be applied is a lie the reader pays for.
      // The database's own code and message are where the constraint name lives. Details are deliberately left
      // out: PostgREST puts the conflicting value there (a promo code id, a user id, a row fragment) and the
      // logger redacts by key name, so a details string would carry those values straight into the log.
      log.error("promo redeem fulfil failed", {
        code: result?.code ?? "unknown",
        dbCode: fulfil?.error?.code ?? null,
        dbMessage: fulfil?.error?.message ?? null,
      });
      return fail(502, "GRANT_FAILED", "Your code was accepted, but unlocking Pro failed. Nothing was charged. Please try again.");
    }

    return NextResponse.json(
      { granted: true, plan: pricing.code, percent: check.percent },
      { status: 200, headers: HEADERS },
    );
  } catch (err: any) {
    log.error("promo redeem failed");
    reportRequestErrorToSentry(req, err);
    return fail(500, "INTERNAL", "Internal server error");
  }
}

export async function POST(req: Request) {
  return handle(req);
}
