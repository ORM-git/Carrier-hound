import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import {
  resolveOrderPricing,
  normalizePlanCode,
} from "@/lib/billing/quota";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { ORDER_LIMIT, orderRateLimitOptions } from "@/lib/billing/orderRateLimit";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { firstCheckoutRefusal, validateOfferForOrder, findOpenOfferOrder, reusableOfferOrder } from "@/lib/billing/offers";
import { validatePromoForOrder } from "@/lib/billing/promoCodes";
import { getOwnedPlan, planRefusal } from "@/lib/billing/planEligibility";
import type { PlanCode } from "@/lib/billing/quota";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";

import { capturePaymentEvent } from "@/lib/analytics/posthogServer";
import { createLogger } from "@/lib/observability/logger";

const baseLog = createLogger({ context: { route: "/api/billing/razorpay/order" } });

/**
 * A refused order is a billing fact, not just a toast. Every post-auth exit records payment_failed with a
 * stable code (RAZORPAY_CONFIG_ERROR, RATE_LIMITED, ORDER_RECORD_FAILED, ...), so a Buy click that never
 * reaches the payment sheet is visible server-side even when the browser reports nothing at all.
 */
function captureOrderFailure(
  code: string,
  userId: string | null | undefined,
  planCode: string | null | undefined,
  env: Record<string, any> | undefined,
): void {
  if (!userId) return;
  const mode: "live" | "test" = getRuntimeEnv("RAZORPAY_MODE", env) === "test" ? "test" : "live";
  void capturePaymentEvent({
    distinctId: userId,
    event: "payment_failed",
    plan: planCode || null,
    kind: "plan",
    mode,
    amountPaise: null,
    currency: null,
    transactionKey: `order_attempt:${code}:${userId}:${Date.now()}`,
    reason: code,
    code,
    env,
  });
}

export const runtime = "edge";

async function getCloudflareEnv(deps?: any): Promise<Record<string, any> | undefined> {
  if (deps?.cfEnv) return deps.cfEnv;
  if (deps?.env) return deps.env;
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext?.();
    if (ctx?.env) {
      return ctx.env as Record<string, any>;
    }
  } catch {}
  try {
    const cfContext = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (cfContext?.env) {
      return cfContext.env as Record<string, any>;
    }
  } catch {}
  return undefined;
}

function isProductionHost(req: Request, deps?: any, cfEnv?: Record<string, any>): boolean {
  if (deps?.isProductionHost !== undefined) {
    return Boolean(deps.isProductionHost);
  }
  const PROD_HOSTS = new Set(["careermonke.com", "www.careermonke.com"]);

  const canonicalizeHost = (raw: string | null | undefined): string => {
    if (!raw || typeof raw !== "string") return "";
    let h = raw.trim().toLowerCase();
    if (h.startsWith("[")) {
      const endBracket = h.indexOf("]");
      if (endBracket !== -1) {
        h = h.slice(1, endBracket);
      }
    } else {
      h = h.split(":")[0];
    }
    while (h.endsWith(".")) {
      h = h.slice(0, -1);
    }
    return h.trim();
  };

  const matchesProd = (candidate: string | null | undefined): boolean => {
    return PROD_HOSTS.has(canonicalizeHost(candidate));
  };

  const getHeader = (name: string): string | null => {
    if (!req?.headers) return null;
    if (typeof req.headers.get === "function") {
      return req.headers.get(name);
    }
    const h = req.headers as any;
    return h[name] || h[name.toLowerCase()] || null;
  };

  // 1. Canonical Host header (must not be overridden by caller-supplied forwarding headers)
  const hostHeader = getHeader("host");
  if (hostHeader) {
    const parts = hostHeader.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  // 2. Canonical request URL
  if (req?.url) {
    try {
      const url = new URL(req.url);
      if (matchesProd(url.hostname) || matchesProd(url.host)) return true;
    } catch {
      // ignore
    }
  }

  // 3. Forwarded host headers (caller-supplied header must never override a production Host or URL)
  const xForwardedHost = getHeader("x-forwarded-host");
  if (xForwardedHost) {
    const parts = xForwardedHost.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  // 4. Deployment environment hints
  const envUrls = [
    getRuntimeEnv("NEXT_PUBLIC_SITE_URL", cfEnv),
    getRuntimeEnv("URL", cfEnv),
    getRuntimeEnv("SITE_URL", cfEnv),
  ];
  for (const envUrl of envUrls) {
    if (envUrl) {
      try {
        const parsed = new URL(envUrl.startsWith("http") ? envUrl : `https://${envUrl}`);
        if (matchesProd(parsed.hostname) || matchesProd(parsed.host)) return true;
      } catch {
        if (matchesProd(envUrl)) return true;
      }
    }
  }

  return false;
}

async function checkAddonEligibility(
  supabaseAdmin: any,
  userId: string,
  deps?: any
): Promise<boolean> {
  if (deps?.checkAddonEligibility) {
    return Boolean(await deps.checkAddonEligibility(userId));
  }

  // 1. Direct query on subscriptions table (matching fulfillment SQL in rpc_record_payment_fulfillment:
  // v_existing_sub IS NOT NULL AND v_existing_sub.status IN ('active', 'trialing')
  // AND v_existing_sub.current_period_end IS NOT NULL AND v_existing_sub.current_period_end > now())
  if (supabaseAdmin?.from) {
    try {
      const { data: sub, error } = await supabaseAdmin
        .from("subscriptions")
        .select("status, current_period_end")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!error && sub) {
        const isStatusValid = sub.status === "active" || sub.status === "trialing";
        if (!isStatusValid) return false;
        if (!sub.current_period_end) return false;
        const periodEnd = new Date(sub.current_period_end);
        if (isNaN(periodEnd.getTime()) || periodEnd.getTime() <= Date.now()) return false;
        return true;
      }
      if (error) {
        return false;
      }
    } catch {
      // If mock client does not support subscriptions table, fall through
    }
  }

  // 2. Fallback to deps.getServerEntitlement with strict alignment to fulfillment SQL
  const entitlementChecker = deps?.getServerEntitlement || getServerEntitlement;
  if (typeof entitlementChecker === "function") {
    try {
      const entitlement = await entitlementChecker(userId);
      if (!entitlement?.isPro) return false;
      if (entitlement.inGracePeriod || entitlement.status === "in_grace_period") return false;
      if (entitlement.status !== "active" && entitlement.status !== "trialing") return false;
      if (!entitlement.expirationDate) return false;
      const expDate = new Date(entitlement.expirationDate);
      if (isNaN(expDate.getTime()) || expDate.getTime() <= Date.now()) return false;
      return true;
    } catch {
      return false;
    }
  }

  return false;
}



export async function POST(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  // Kept for the catch-all: an unexpected throw is still a Buy click that ended without a sheet.
  let requestUserId: string | null = null;
  try {
    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      return NextResponse.json(
        { error: "Billing is currently unavailable", code: "BILLING_DISABLED" },
        { status: 503 }
      );
    }

    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Missing or invalid authorization header" },
        { status: 401 }
      );
    }

    const token = authHeader.replace("Bearer ", "").trim();
    let supabaseAdmin: any;

    if (deps.getSupabaseAdmin) {
      supabaseAdmin = deps.getSupabaseAdmin();
    } else {
      const supabaseUrl =
        getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", cfEnv) ||
        getRuntimeEnv("SUPABASE_URL", cfEnv) ||
        "https://szakevhxhwpeskidvtfs.supabase.co";
      const serviceRoleKey =
        getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
        getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv);

      if (!supabaseUrl || !serviceRoleKey) {
        const empty = emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "billing/order", cfEnv);
        if (empty) return NextResponse.json(empty, { status: 500 });
        return NextResponse.json(
          { error: "Supabase service configuration missing" },
          { status: 500 }
        );
      }

      // Verify user session token
      supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
        auth: { persistSession: false },
      });
    }

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json({ error: "Invalid user session token" }, { status: 401 });
    }
    requestUserId = user.id;

    // Server-authoritative mode & key validation (Audit Blocker B2)
    // 1. Explicit env var RAZORPAY_MODE is strictly required: allowed values "test" or "live".
    // If unset or any other value, return 503 with generic config error (never env var name or value).
    const configuredMode = getRuntimeEnv("RAZORPAY_MODE", cfEnv);
    if (configuredMode !== "test" && configuredMode !== "live") {
      // The response stays generic; the log says which value was wrong, so the next occurrence is a one-line diagnosis
      // instead of an investigation. Never the value itself, only its name and whether it was absent or unusable.
      log.error("Payment configuration error: mode absent or not test/live", {
        key: "RAZORPAY_MODE",
        state: configuredMode ? "unusable" : "absent",
      });
      // Distinct analytics code per condition (18 Dec): all four config paths used to report RAZORPAY_CONFIG_ERROR, so a
      // checkout that failed this way could not be told apart from the other three without the Cloudflare log. The
      // user-facing code below is unchanged - only the captured code is more specific.
      captureOrderFailure("ORDER_RAZORPAY_MODE_MISSING", user?.id, null, cfEnv);
      return NextResponse.json(
        {
          error: "Payment configuration error",
          code: "RAZORPAY_CONFIG_ERROR",
        },
        { status: 503 }
      );
    }

    const keyId =
      getRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", cfEnv) ||
      getRuntimeEnv("RAZORPAY_KEY_ID", cfEnv);
    const keySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", cfEnv);

    if (!keyId || !keySecret) {
      const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "billing/order", cfEnv);
      if (!empty) log.error("Payment configuration error: gateway credentials absent", {
        key: !keyId ? "RAZORPAY_KEY_ID" : "RAZORPAY_KEY_SECRET",
        state: "absent",
      });
      captureOrderFailure(empty ? "ORDER_ENV_EMPTY" : "ORDER_RAZORPAY_CREDENTIALS_MISSING", user?.id, null, cfEnv);
      if (empty) return NextResponse.json(empty, { status: 503 });
      return NextResponse.json(
        {
          error: "Payment configuration error",
          code: "RAZORPAY_CONFIG_ERROR",
        },
        { status: 503 }
      );
    }

    // 2. Mode must match configured key prefix:
    // RAZORPAY_MODE=test requires an rzp_test_ key
    // RAZORPAY_MODE=live requires an rzp_live_ key
    // Any mismatch returns the same 503 config error.
    const resolvedMode = getRazorpayKeyMode(keyId);
    const expectedPrefix = configuredMode === "test" ? "rzp_test_" : "rzp_live_";
    if (!keyId.startsWith(expectedPrefix) || resolvedMode !== configuredMode) {
      log.error("Payment configuration error: key prefix does not match configured mode", {
        key: "NEXT_PUBLIC_RAZORPAY_KEY_ID",
        state: "prefix_mismatch",
        mode: configuredMode,
      });
      captureOrderFailure("ORDER_RAZORPAY_KEY_MODE_MISMATCH", user?.id, null, cfEnv);
      return NextResponse.json(
        {
          error: "Payment configuration error",
          code: "RAZORPAY_CONFIG_ERROR",
        },
        { status: 503 }
      );
    }

    // 3. On production host (careermonke.com and www.careermonke.com), refuse rzp_test_ keys even if RAZORPAY_MODE=test.
    if (
      isProductionHost(req, deps, cfEnv) &&
      (keyId.startsWith("rzp_test_") || configuredMode === "test")
    ) {
      log.error("FATAL CONFIGURATION ERROR: Razorpay test keys refused on production host", {
        key: "RAZORPAY_MODE",
        state: "test_on_production_host",
        mode: configuredMode,
      });
      captureOrderFailure("RAZORPAY_TEST_KEYS_ON_PROD", user?.id, null, cfEnv);
      return NextResponse.json(
        {
          error: "Payment configuration error",
          code: "RAZORPAY_CONFIG_ERROR",
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));

    // Resolve server-authoritative price from plans/addon_packs catalog, ignoring any client amount
    const pricing = resolveOrderPricing({
      planCode: body.planCode,
      planId: body.planId || (!body.addonCode && !body.planCode ? "monthly" : undefined),
      addonCode: body.addonCode,
    });

    if (!pricing) {
      captureOrderFailure("INVALID_PLAN_CODE", user?.id, null, cfEnv);
      return NextResponse.json({ error: "Invalid plan or addon code" }, { status: 400 });
    }

    // Fail-closed server ban check (verifyUserNotBanned / blocked_users) for both plans and add-ons
    const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
    const banCheck = await banChecker(supabaseAdmin, user.id, user.user_metadata);
    if (banCheck?.isBlocked) {
      return NextResponse.json(
        {
          error: banCheck.error || "Account suspended. Access revoked by administrator.",
          code: "USER_BLOCKED",
        },
        { status: banCheck.isServiceUnavailable ? 503 : 403 }
      );
    }

    // A plan purchase must be an upgrade: refuse the same plan or a lower one while a plan is active.
    // Fails closed when ownership cannot be read. Add-ons are not plans and skip this.
    if (pricing.type === "plan") {
      const owned = await getOwnedPlan(supabaseAdmin, user.id);
      if (!owned.ok) {
        return NextResponse.json(
          { error: "Could not verify your current plan. Please try again shortly.", code: "PLAN_CHECK_UNAVAILABLE" },
          { status: 503 }
        );
      }
      const refusal = planRefusal(owned.plan, pricing.code as PlanCode);
      if (refusal === "PLAN_ALREADY_OWNED") {
        return NextResponse.json(
          {
            error: "You already have this plan",
            code: refusal,
          },
          { status: 409 }
        );
      }
      if (refusal) {
        return NextResponse.json(
          {
            error: "You already have a higher plan",
            code: refusal,
          },
          { status: 409 }
        );
      }
    }

    // Add-ons require active Pro subscription (aligned with fulfillment SQL)
    if (pricing.type === "addon") {
      // Pre-charge eligibility check: status active/trialing AND current_period_end not null and in future
      const isEligible = await checkAddonEligibility(supabaseAdmin, user.id, deps);
      if (!isEligible) {
        return NextResponse.json(
          {
            error: "Active Pro subscription required to activate add-on credits",
            code: "PRO_REQUIRED",
          },
          { status: 403 }
        );
      }
    }

    // Rate limit NEW order creation only (fail-closed shared store; engineering default
    // aligned with the existing AI strict per-user limit - not a user-facing policy).
    // Runs after auth and all validation, BEFORE any Razorpay order creation or
    // payment_orders insert. No dedupe/idempotency semantics: allowed requests proceed
    // exactly as before.
    // A slow store must not refuse a purchase (28 Dec 2026). This call was strict with no budget and no fallback, so a
    // store that missed its 250 ms budget answered 503 RATE_LIMIT_UNAVAILABLE - before any Razorpay order existed - and
    // the reader's payment page was broken by a limiter they never reached. Same fix shape as /api/ai (d19a20f8d):
    // the isolate's own counter decides while the store cannot answer, at the same window and ceiling, so order-spam
    // protection is unchanged and its refusal is still a 429. `fail_closed` stays the default for every strict caller
    // that does not opt in, which is what the cell beside this one pins.
    const orderLimitKey = `billing_order:user:${user.id}`;
    const rateLimitChecker = deps.checkRateLimit || checkSharedRateLimitStrict;
    const orderRateLimit = await rateLimitChecker(orderLimitKey, ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds, orderRateLimitOptions(cfEnv, orderLimitKey));
    if (!orderRateLimit.allowed) {
      if (orderRateLimit.source === "unavailable") {
        log.error("Order rate limit store unavailable; failing closed");
        captureOrderFailure("RATE_LIMIT_UNAVAILABLE", user.id, body.planCode, cfEnv);
        return NextResponse.json(
          {
            error: "Order rate limiting is temporarily unavailable. Please try again shortly.",
            code: "RATE_LIMIT_UNAVAILABLE",
          },
          { status: 503, headers: { "Retry-After": "30" } }
        );
      }
      const retryAfter = Math.max(1, Math.ceil(orderRateLimit.retryAfter || 0));
      captureOrderFailure("RATE_LIMITED", user.id, body.planCode, cfEnv);
      return NextResponse.json(
        {
          error: "Too many order attempts. Please wait before trying again.",
          code: "RATE_LIMITED",
        },
        { status: 429, headers: { "Retry-After": String(retryAfter) } }
      );
    }

    // First-payment offer: only when the request names one. The server re-validates it (owner, plan, expiry,
    // first payment only) and prices it itself; the client never sends an amount. Any failure refuses the order
    // so a user is never charged full price for an offer they were shown.
    let amountInPaise = pricing.amount_paise;
    let appliedOffer: { offerId: string; percent: number } | null = null;
    let appliedPromo: { promoId: string; percent: number } | null = null;
    const hasOffer = body.offerId !== undefined && body.offerId !== null && body.offerId !== "";
    const hasPromo = body.promoCode !== undefined && body.promoCode !== null && body.promoCode !== "";
    // Row 117: Razorpay cannot take a zero-amount order, and forwarding one came back as the gateway's generic
    // checkout error. A cart that resolves to nothing to charge is answered here instead, before the gateway call
    // and before any payment_orders row. The only path that prices at zero today is a 100%-off code
    // (validatePromoForOrder prices it at exactly 0); the redeem route serves that grant without a checkout, so a
    // request like this is one that should not have been made. Nothing is charged and nothing is created.
    // A typed promo code and the spin offer are alternatives: never both on one order.
    if (hasOffer && hasPromo) {
      return NextResponse.json(
        { error: "Choose either the offer or the promo code", code: "DISCOUNT_CHOICE_REQUIRED" },
        { status: 409 }
      );
    }
    // The first checkout needs a spin or a code (owner, 31 Dec 2026). Someone who has paid before has no gate.
    if (pricing.type === "plan" && !hasOffer && !hasPromo) {
      const refusal = await firstCheckoutRefusal(supabaseAdmin, user.id);
      if (refusal) {
        captureOrderFailure(refusal.code, user.id, pricing.code, cfEnv);
        return NextResponse.json({ error: refusal.error, code: refusal.code }, { status: refusal.status });
      }
    }
    if (hasPromo) {
      const promoCheck = await validatePromoForOrder(supabaseAdmin, user.id, body.promoCode, pricing);
      if (!promoCheck.ok) {
        return NextResponse.json(
          { error: "This promo code cannot be applied to this order", code: promoCheck.code },
          { status: promoCheck.status }
        );
      }
      // Checked before the open-order reuse below: a row left at `created` with amount 0 by a redeem whose grant
      // failed would otherwise be handed back to the client as an order id Razorpay never issued.
      if (!Number.isInteger(promoCheck.amountPaise) || promoCheck.amountPaise < 1) {
        captureOrderFailure("ZERO_AMOUNT_ORDER", user.id, pricing.code, cfEnv);
        return NextResponse.json(
          {
            error: "This code covers the full price, so there is nothing to pay. Redeem the code without a checkout.",
            code: "ZERO_AMOUNT_ORDER",
          },
          { status: 422 }
        );
      }
      if (promoCheck.openOrder) {
        const o = promoCheck.openOrder;
        if (o.provider_order_id && o.plan_code === pricing.code && o.amount_paise === promoCheck.amountPaise && o.mode === resolvedMode) {
          // Same unpaid checkout again: no new Razorpay order, no new row.
          return NextResponse.json({ orderId: o.provider_order_id, amount: o.amount_paise, currency: o.currency || pricing.currency, keyId });
        }
        return NextResponse.json(
          { error: "An order with this promo code is already in progress", code: "PROMO_ORDER_PENDING" },
          { status: 409 }
        );
      }
      amountInPaise = promoCheck.amountPaise;
      appliedPromo = { promoId: promoCheck.promoId, percent: promoCheck.percent };
    }
    if (hasOffer) {
      const offerCheck = await validateOfferForOrder(supabaseAdmin, user.id, body.offerId, pricing);
      if (!offerCheck.ok) {
        return NextResponse.json(
          { error: "This offer cannot be applied to this order", code: offerCheck.code },
          { status: offerCheck.status }
        );
      }
      if (!Number.isInteger(offerCheck.amountPaise) || offerCheck.amountPaise < 1) {
        captureOrderFailure("ZERO_AMOUNT_ORDER", user.id, pricing.code, cfEnv);
        return NextResponse.json(
          {
            error: "This offer leaves nothing to pay, so no order was created. Try again without the offer.",
            code: "ZERO_AMOUNT_ORDER",
          },
          { status: 422 }
        );
      }
      const open = await findOpenOfferOrder(supabaseAdmin, offerCheck.offerId, pricing.code, user.id);
      if (!open.ok) {
        return NextResponse.json({ error: "Offer is temporarily unavailable", code: "OFFER_UNAVAILABLE" }, { status: 503 });
      }
      if (open.exists) {
        const reuse = reusableOfferOrder(open.order, offerCheck.amountPaise, resolvedMode);
        if (reuse) {
          // Same unpaid checkout again (second tab, or an abandoned one): no new Razorpay order, no new row.
          return NextResponse.json({
            orderId: reuse.provider_order_id,
            amount: reuse.amount_paise,
            currency: reuse.currency || pricing.currency,
            keyId,
          });
        }
        return NextResponse.json(
          { error: "An order for this offer is already in progress", code: "OFFER_ORDER_PENDING" },
          { status: 409 }
        );
      }
      amountInPaise = offerCheck.amountPaise;
      appliedOffer = { offerId: offerCheck.offerId, percent: offerCheck.percent };
    }
    // Belt and braces: whatever the discounts resolved to, and whatever a misconfigured catalog says, nothing is
    // forwarded to the gateway below a rupee.
    if (!Number.isInteger(amountInPaise) || amountInPaise < 1) {
      captureOrderFailure("ZERO_AMOUNT_ORDER", user.id, pricing.code, cfEnv);
      return NextResponse.json(
        {
          error: "There is nothing to charge for this order, so no order was created. Contact support with the plan you tried to buy.",
          code: "ZERO_AMOUNT_ORDER",
        },
        { status: 422 }
      );
    }

    const currency = pricing.currency;
    const receipt = `rcpt_${user.id.slice(0, 8)}_${Date.now()}`;

    // Call Razorpay REST API
    const credentials = btoa(`${keyId}:${keySecret}`);
    const fetchCaller = deps.fetchFn || fetch;
    const rzpRes = await fetchCaller("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${credentials}`,
      },
      body: JSON.stringify({
        amount: amountInPaise,
        currency,
        receipt,
        notes: {
          user_id: user.id,
          email: user.email || "",
          type: pricing.type,
          code: pricing.code,
          ...(appliedOffer ? { offer_id: appliedOffer.offerId, offer_percent: String(appliedOffer.percent) } : {}),
          ...(appliedPromo ? { promo_code_id: appliedPromo.promoId, promo_percent: String(appliedPromo.percent) } : {}),
        },
      }),
    });

    if (!rzpRes.ok) {
      const err = await rzpRes.json().catch(() => ({}));
      captureOrderFailure(`RAZORPAY_ORDER_${rzpRes.status || 500}`, user.id, pricing.code, cfEnv);
      return NextResponse.json(
        { error: err.error?.description || "Failed to create Razorpay order" },
        { status: rzpRes.status || 500 }
      );
    }

    const orderData = await rzpRes.json();

    // Record order in payment_orders table with status 'created' and resolved server mode
    const insertResult = supabaseAdmin.from("payment_orders").insert({
      user_id: user.id,
      provider: "razorpay",
      provider_order_id: orderData.id,
      plan_code: pricing.type === "plan" ? pricing.code : null,
      addon_code: pricing.type === "addon" ? pricing.code : null,
      amount_paise: amountInPaise,
      currency,
      status: "created",
      mode: resolvedMode,
      ...(appliedOffer ? { offer_id: appliedOffer.offerId } : {}),
      ...(appliedPromo ? { promo_code_id: appliedPromo.promoId } : {}),
    });

    let orderRow: any = null;
    let insertErr: any = null;

    if (insertResult && typeof insertResult.select === "function") {
      const { data, error } = await insertResult.select("id").single();
      orderRow = data;
      insertErr = error;
    } else {
      const res = await insertResult;
      insertErr = res?.error;
    }

    if (insertErr && appliedOffer && (insertErr as any).code === "23505") {
      // Lost the race to a parallel offer order: the partial unique index allows one non-failed order per offer.
      return NextResponse.json(
        { error: "An order for this offer is already in progress", code: "OFFER_ORDER_PENDING" },
        { status: 409 }
      );
    }
    if (insertErr && appliedPromo && (insertErr as any).code === "23505") {
      // Lost the race to a parallel order with the same code by the same user (partial unique index).
      return NextResponse.json(
        { error: "An order with this promo code is already in progress", code: "PROMO_ORDER_PENDING" },
        { status: 409 }
      );
    }
    if (insertErr) {
      captureOrderFailure("ORDER_RECORD_FAILED", user.id, pricing.code, cfEnv);
      log.error("Critical: payment_orders insert failed; failing closed", {
        error: insertErr?.message || String(insertErr),
      });
      return NextResponse.json(
        {
          error: "Failed to initialize order tracking. Please try again.",
          code: "ORDER_RECORD_FAILED",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      orderId: orderData.id,
      amount: orderData.amount,
      currency: orderData.currency,
      keyId,
    });
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    captureOrderFailure("ORDER_UNEXPECTED", requestUserId, null, cfEnv);
    return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
  }
}
