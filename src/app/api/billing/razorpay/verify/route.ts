import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { recordFailedEvent } from "@/lib/events/failedEvents";
import { rpcWithRetry } from "@/lib/db/rpcRetry";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { checkOfferOrderStillPayable } from "@/lib/billing/offers";
import { capturePaymentEvent, paymentPersonProperties } from "@/lib/analytics/posthogServer";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";

import { createLogger } from "@/lib/observability/logger";

const baseLog = createLogger({ context: { route: "/api/billing/razorpay/verify" } });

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

interface VerifyPayload {
  order_id?: string;
  payment_id?: string;
  razorpay_signature?: string;
  // Also accept standard Razorpay handler parameter names
  razorpay_order_id?: string;
  razorpay_payment_id?: string;
}

/**
 * Constant-time string comparison preventing timing oracles.
 * Always compares every character without early exit.
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Computes a fixed-length SHA-256 hex digest using Web Crypto.
 */
async function computeSha256Hex(value: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(value);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function verifySignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret: string
): Promise<boolean> {
  if (!orderId || !paymentId || !signature || !secret) return false;

  try {
    const encoder = new TextEncoder();
    const data = encoder.encode(`${orderId}|${paymentId}`);
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const signatureBuffer = await crypto.subtle.sign("HMAC", key, data);
    const hashArray = Array.from(new Uint8Array(signatureBuffer));
    const expected = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");

    // Constant-time comparison over fixed-length SHA-256 digests (no early exit)
    const [expectedDigest, signatureDigest] = await Promise.all([
      computeSha256Hex(expected.toLowerCase()),
      computeSha256Hex(signature.trim().toLowerCase()),
    ]);
    return constantTimeEqual(expectedDigest, signatureDigest);
  } catch (e) {
    baseLog.error("Signature computation error", { error: String(e) });
    return false;
  }
}

/**
 * A rejection recorded before a valid session has no order this server can vouch for: every id in the body is
 * whatever the caller sent, and the route has no rate limit, so keying those rows on the body id would let an
 * unauthenticated caller mint one row per request. They share one row per reason per coarse bucket instead, so a
 * flood refreshes a single row. Post-auth reasons keep the per-order key, where the order id is the handle
 * support actually needs.
 */
const PRE_AUTH_REJECTION_BUCKET_MS = 15 * 60 * 1000;

export async function POST(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  // Read the body once, before any rejection: every early return below has to leave a durable record of
  // WHICH order it refused, and the pending panel's "Check payment status" sends the same body again.
  const body: VerifyPayload = await req.json().catch(() => ({} as VerifyPayload));
  const bodyOrderId = body.order_id || body.razorpay_order_id;
  const bodyPaymentId = body.payment_id || body.razorpay_payment_id;

  /**
   * A rejected verify used to leave nothing behind: the buyer's stuck screen had to be inferred from a log
   * line that was never written. Each early return below records its reason, the order and payment it was
   * about, and whether a session was present. Never the signature, card data or any secret.
   */
  const recordRejection = async (input: {
    reason: string;
    status: number;
    sessionPresent: boolean;
    sessionValid?: boolean;
    admin?: any;
    extra?: Record<string, any>;
  }) => {
    try {
      const authenticated = input.sessionValid === true;
      await recordFailedEvent({
        source: "razorpay_verify_rejected",
        // Post-auth: one row per order. Pre-auth: one row per reason per bucket, never per caller-supplied id.
        eventId: authenticated
          ? `verify-reject:${input.reason}:${bodyOrderId || bodyPaymentId || "no-ids"}`
          : `verify-reject:${input.reason}:bucket-${Math.floor(Date.now() / PRE_AUTH_REJECTION_BUCKET_MS)}`,
        payload: {
          order_id: bodyOrderId || null,
          payment_id: bodyPaymentId || null,
          reason: input.reason,
          http_status: input.status,
          session_present: input.sessionPresent,
          session_valid: input.sessionValid ?? null,
          ...(input.extra || {}),
        },
        error: new Error(`verify rejected: ${input.reason}`),
        supabaseClient: input.admin,
      });
    } catch (_) {
      // A recorder failure never changes the response.
    }
  };

  try {
    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      await recordRejection({ reason: "billing_disabled", status: 503, sessionPresent: false });
      return NextResponse.json(
        { error: "Billing is currently unavailable", code: "BILLING_DISABLED" },
        { status: 503 }
      );
    }

    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      // No session at all: the case a UPI return produces. Recorded so a stuck buyer is readable, not inferred.
      await recordRejection({ reason: "no_auth_header", status: 401, sessionPresent: false });
      return NextResponse.json({ error: "Missing or invalid authorization header" }, { status: 401 });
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
        await recordRejection({ reason: "config_missing", status: 500, sessionPresent: true, sessionValid: false });
        return NextResponse.json({ error: "Supabase service configuration missing" }, { status: 500 });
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
      await recordRejection({
        reason: "invalid_session",
        status: 401,
        sessionPresent: true,
        sessionValid: false,
        admin: supabaseAdmin,
        extra: { session_error: String((userError as any)?.message || "no user").slice(0, 120) },
      });
      return NextResponse.json({ error: "Invalid user session token" }, { status: 401 });
    }

    const keyId =
      getRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", cfEnv) ||
      getRuntimeEnv("RAZORPAY_KEY_ID", cfEnv) ||
      "";
    const keySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", cfEnv);

    if (!keySecret || !keyId) {
      await recordRejection({ reason: "keys_missing", status: 503, sessionPresent: true, sessionValid: true, admin: supabaseAdmin });
      return NextResponse.json(
        { error: "test keys not configured", code: "RAZORPAY_TEST_KEYS_NOT_CONFIGURED" },
        { status: 503 }
      );
    }

    const serverMode = getRazorpayKeyMode(keyId);
    if (serverMode === "unknown") {
      await recordRejection({ reason: "keys_missing", status: 503, sessionPresent: true, sessionValid: true, admin: supabaseAdmin });
      return NextResponse.json(
        { error: "test keys not configured", code: "RAZORPAY_TEST_KEYS_NOT_CONFIGURED" },
        { status: 503 }
      );
    }

    const orderId = bodyOrderId;
    const paymentId = bodyPaymentId;
    const signature = body.razorpay_signature;

    if (!orderId || !paymentId || !signature) {
      await recordRejection({
        reason: "missing_fields",
        status: 400,
        sessionPresent: true,
        sessionValid: true,
        admin: supabaseAdmin,
        extra: { has_order_id: Boolean(orderId), has_payment_id: Boolean(paymentId), has_signature: Boolean(signature) },
      });
      return NextResponse.json(
        { error: "Missing required order_id, payment_id or razorpay_signature" },
        { status: 400 }
      );
    }

    // Verify HMAC-SHA256 signature
    const isValid = await verifySignature(orderId, paymentId, signature, keySecret);
    if (!isValid) {
      await recordRejection({
        reason: "invalid_signature",
        status: 400,
        sessionPresent: true,
        sessionValid: true,
        admin: supabaseAdmin,
      });
      return NextResponse.json(
        { error: "Invalid payment signature", code: "INVALID_SIGNATURE" },
        { status: 400 }
      );
    }

    // Look up order in payment_orders table belonging to user (REQUIRED - Fail closed)
    const { data: orderRow, error: orderErr } = await supabaseAdmin
      .from("payment_orders")
      .select("id, provider, mode, provider_order_id, plan_code, addon_code, amount_paise, currency, status, promo_code_id")
      .eq("provider_order_id", orderId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (orderErr || !orderRow) {
      await recordRejection({
        reason: "order_not_found",
        status: 404,
        sessionPresent: true,
        sessionValid: true,
        admin: supabaseAdmin,
        extra: { user_id: user.id, order_error: String((orderErr as any)?.message || "").slice(0, 120) },
      });
      return NextResponse.json(
        { error: "Payment order record not found or access denied", code: "ORDER_NOT_FOUND" },
        { status: 404 }
      );
    }

    // Check provider
    if (orderRow.provider && orderRow.provider !== "razorpay") {
      return NextResponse.json(
        { error: "Invalid payment provider", code: "INVALID_PROVIDER" },
        { status: 400 }
      );
    }

    // Check order mode vs server mode
    const orderMode = orderRow.mode || (orderRow.provider_order_id?.startsWith("order_test_") ? "test" : "live");
    if (orderMode !== serverMode) {
      return NextResponse.json(
        {
          error: `Order mode mismatch: cannot verify ${orderMode} order with ${serverMode} credentials`,
          code: "MODE_MISMATCH",
        },
        { status: 400 }
      );
    }

    // Fail closed on payload vs order row mismatch (null-safe and symmetric)
    const payloadPlan = (body as any).planCode ?? (body as any).plan_code;
    const payloadPlanId = (body as any).planId ?? (body as any).plan_id;
    const payloadAddon = (body as any).addonCode ?? (body as any).addon_code;
    const payloadAmount = (body as any).amount;

    if (payloadAmount !== undefined && payloadAmount !== null) {
      const numAmount = Number(payloadAmount);
      if (isNaN(numAmount) || numAmount !== (orderRow.amount_paise ?? null)) {
        return NextResponse.json(
          { error: "Payment amount does not match recorded order amount", code: "AMOUNT_MISMATCH" },
          { status: 400 }
        );
      }
    }

    const isAddonOrder = Boolean(orderRow.addon_code);
    if (payloadAddon !== undefined && payloadAddon !== null && payloadAddon !== (orderRow.addon_code ?? null)) {
      return NextResponse.json({ error: "Addon code does not match recorded order", code: "ADDON_MISMATCH" }, { status: 400 });
    }
    const expectedItem = isAddonOrder ? orderRow.addon_code : (orderRow.plan_code ?? null);
    if (payloadPlan !== undefined && payloadPlan !== null && payloadPlan !== expectedItem) {
      return NextResponse.json(
        { error: "Plan code does not match recorded order", code: "PLAN_MISMATCH" },
        { status: 400 }
      );
    }

    if (payloadPlanId !== undefined && payloadPlanId !== null && payloadPlanId !== expectedItem) {
      return NextResponse.json(
        { error: "Plan ID does not match recorded order", code: "PLAN_MISMATCH" },
        { status: 400 }
      );
    }

    if (!orderRow.plan_code && !orderRow.addon_code) {
      return NextResponse.json(
        { error: "Order record is missing valid plan or addon item", code: "INVALID_ORDER_STATE" },
        { status: 400 }
      );
    }

    // Idempotent: a second verify on an already paid order returns without granting again
    if (orderRow.status === "paid") {
      return NextResponse.json({
        success: true,
        message: "Order already verified and paid",
        alreadyPaid: true,
        testMode: serverMode === "test",
        isPro: serverMode === "live" && Boolean(orderRow.plan_code),
        orderId: orderRow.id,
      });
    }

    // Offer orders: refuse once the offer expired beyond the grace window. The offer_id link is read separately so a
    // database without the column (migration 20261204c not applied) cannot have offer orders and verify is unchanged.
    {
      let linkedOfferId: string | null = null;
      try {
        const { data: offerLink, error: offerLinkErr } = await supabaseAdmin
          .from("payment_orders")
          .select("offer_id")
          .eq("id", orderRow.id)
          .maybeSingle();
        linkedOfferId = !offerLinkErr && typeof offerLink?.offer_id === "string" ? offerLink.offer_id : null;
      } catch {
        linkedOfferId = null;
      }
      if (linkedOfferId) {
        const payable = await checkOfferOrderStillPayable(supabaseAdmin, user.id, linkedOfferId);
        if (!payable.ok) {
          return NextResponse.json(
            { error: "This offer order can no longer be completed", code: payable.code },
            { status: payable.status }
          );
        }
      }
    }

    // Authoritative Server-Side Razorpay Verification (Launch Scope Requirement 4)
    // Fetch payment from Razorpay and require captured status with matching amount and currency
    const fetchCaller = deps.fetchFn;
    const rzpCreds = btoa(`${keyId}:${keySecret}`);
    let rzpPayment: any = null;

    if (deps.fetchRazorpayPayment) {
      rzpPayment = await deps.fetchRazorpayPayment(paymentId);
    } else if (fetchCaller) {
      try {
        const rzpPayRes = await fetchCaller(`https://api.razorpay.com/v1/payments/${paymentId}`, {
          method: "GET",
          headers: {
            Authorization: `Basic ${rzpCreds}`,
          },
        });
        if (!rzpPayRes.ok) {
          const errData = await rzpPayRes.json().catch(() => ({}));
          log.error("Razorpay payment fetch failed", { status: rzpPayRes.status, err: errData });
          return NextResponse.json(
            { error: "Payment verification failed with provider", code: "PAYMENT_VERIFICATION_FAILED" },
            { status: 400 }
          );
        }
        rzpPayment = await rzpPayRes.json();
      } catch (fetchErr: any) {
        log.error("Network error during Razorpay payment fetch", { error: fetchErr?.message || String(fetchErr) });
        return NextResponse.json(
          { error: "Payment verification failed with provider", code: "PAYMENT_VERIFICATION_FAILED" },
          { status: 502 }
        );
      }
    } else {
      try {
        const rzpPayRes = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}`, {
          method: "GET",
          headers: {
            Authorization: `Basic ${rzpCreds}`,
          },
        });
        if (!rzpPayRes.ok) {
          const errData = await rzpPayRes.json().catch(() => ({}));
          log.error("Razorpay payment fetch failed", { status: rzpPayRes.status, err: errData });
          return NextResponse.json(
            { error: "Payment verification failed with provider", code: "PAYMENT_VERIFICATION_FAILED" },
            { status: 400 }
          );
        }
        rzpPayment = await rzpPayRes.json();
      } catch (fetchErr: any) {
        log.error("Network error during Razorpay payment fetch", { error: fetchErr?.message || String(fetchErr) });
        return NextResponse.json(
          { error: "Payment verification failed with provider", code: "PAYMENT_VERIFICATION_FAILED" },
          { status: 502 }
        );
      }
    }

    if (!rzpPayment || typeof rzpPayment !== "object") {
      return NextResponse.json(
        { error: "Unable to retrieve payment details from provider", code: "PAYMENT_NOT_FOUND" },
        { status: 400 }
      );
    }

    // Require exact non-empty payment ID matching request paymentId
    const rzpId = typeof rzpPayment.id === "string" ? rzpPayment.id.trim() : "";
    if (!rzpId || rzpId !== paymentId) {
      log.warn("Payment ID mismatch or missing from provider response", { rzpId, paymentId });
      return NextResponse.json(
        { error: "Payment verification failed with provider: invalid payment ID", code: "PAYMENT_ID_MISMATCH" },
        { status: 400 }
      );
    }

    // Require exact non-empty order_id matching request orderId
    const rzpOrderId = typeof rzpPayment.order_id === "string" ? rzpPayment.order_id.trim() : "";
    if (!rzpOrderId || rzpOrderId !== orderId) {
      log.warn("Payment order_id mismatch with request", { paymentOrderId: rzpPayment.order_id, expected: orderId });
      return NextResponse.json(
        { error: "Payment order mismatch", code: "ORDER_MISMATCH" },
        { status: 400 }
      );
    }

    // Require captured status
    if (rzpPayment.status !== "captured") {
      log.warn("Payment rejected: status is not captured", { paymentId, status: rzpPayment.status });
      // Billing fact, server-side: the provider itself says this payment is not captured. Constant reason code
      // only - the provider's status string is not free text we want in an analytics property.
      await capturePaymentEvent({
        distinctId: user.id,
        event: "payment_failed",
        plan: orderRow.addon_code || orderRow.plan_code || null,
        kind: orderRow.addon_code ? "addon" : "plan",
        mode: serverMode,
        amountPaise: orderRow.amount_paise,
        currency: orderRow.currency,
        transactionKey: paymentId,
        reason: "not_captured",
        env: await getCloudflareEnv(),
      });
      return NextResponse.json(
        { error: `Payment is not captured (status: ${rzpPayment.status})`, code: "PAYMENT_NOT_CAPTURED" },
        { status: 400 }
      );
    }

    // Require finite exact amount matching orderRow.amount_paise
    const rzpAmount = Number(rzpPayment.amount);
    if (
      rzpPayment.amount === null ||
      rzpPayment.amount === undefined ||
      !Number.isFinite(rzpAmount) ||
      rzpAmount <= 0 ||
      rzpAmount !== Number(orderRow.amount_paise)
    ) {
      log.warn("Payment amount mismatch with orderRow", { rzpAmount, orderPaise: orderRow.amount_paise });
      return NextResponse.json(
        { error: "Payment amount does not match recorded order amount", code: "AMOUNT_MISMATCH" },
        { status: 400 }
      );
    }

    // Require exact non-empty currency matching orderRow.currency
    const rzpCurrency = typeof rzpPayment.currency === "string" ? rzpPayment.currency.trim().toUpperCase() : "";
    const expectedCurrency = (orderRow.currency || "INR").trim().toUpperCase();
    if (!rzpCurrency || rzpCurrency !== expectedCurrency) {
      log.warn("Payment currency mismatch with orderRow", { rzpCurrency, expectedCurrency });
      return NextResponse.json(
        { error: "Payment currency does not match recorded order currency", code: "CURRENCY_MISMATCH" },
        { status: 400 }
      );
    }

    // Promo order: first payment only. The money is already captured, so a user who paid something else in
    // the meantime is still fulfilled; the case is recorded for the admin to review (never silently lost).
    if (orderRow.promo_code_id) {
      try {
        const { data: earlier } = await supabaseAdmin
          .from("payment_orders").select("id").eq("user_id", user.id).eq("status", "paid").neq("id", orderRow.id).limit(1);
        if (Array.isArray(earlier) && earlier.length > 0) {
          log.warn("Promo order paid after an earlier paid order", { orderId });
          await recordFailedEvent({
            source: "razorpay_verify_promo_review",
            eventId: `verify-promo:${serverMode}:${paymentId}`,
            payload: { order_id: orderId, user_id: user.id, promo_code_id: orderRow.promo_code_id },
            error: new Error("promo order paid after an earlier paid order"),
            supabaseClient: supabaseAdmin,
          });
        }
      } catch (_) {}
    }

    // Fulfillment happens only through the atomic SQL RPC fulfil_payment_order
    const { data: fulfilRes, error: fulfilErr } = await rpcWithRetry(() =>
      supabaseAdmin.rpc("fulfil_payment_order", {
        p_provider_order_id: orderId,
        p_user_id: user.id,
        p_expected_mode: serverMode,
      })
    );

    if (fulfilErr) {
      log.error("Payment fulfillment RPC error", { error: fulfilErr.message });
      // Record-only incident: a captured payment whose fulfilment RPC threw must not be lost.
      // Recorder failure NEVER changes this response (same shape as the webhook handler).
      try {
        await recordFailedEvent({
          source: "razorpay_verify",
          eventId: `verify:${serverMode}:${paymentId}`,
          payload: {
            order_id: orderId,
            user_id: user.id,
            mode: serverMode,
            plan_code: orderRow.plan_code,
            addon_code: orderRow.addon_code,
          },
          error: fulfilErr,
          supabaseClient: supabaseAdmin,
        });
      } catch (_) {}
      return NextResponse.json(
        { error: "Payment fulfillment failed", code: "FULFILLMENT_FAILED" },
        { status: 500 }
      );
    }

    if (!fulfilRes || !fulfilRes.success) {
      // Genuinely-paid short-circuit: never recorded. already_paid is an idempotent success,
      // and ORDER_INVALID_STATE with the in-scope order row already "paid" means a sibling
      // path (webhook) fulfilled first - not an incident.
      const genuinelyPaid =
        Boolean(fulfilRes?.already_paid) ||
        (fulfilRes?.code === "ORDER_INVALID_STATE" && orderRow.status === "paid");
      if (!genuinelyPaid) {
        try {
          await recordFailedEvent({
            source: "razorpay_verify",
            eventId: `verify:${serverMode}:${paymentId}`,
            payload: {
              order_id: orderId,
              user_id: user.id,
              mode: serverMode,
              plan_code: orderRow.plan_code,
              addon_code: orderRow.addon_code,
            },
            error: fulfilRes?.error || "fulfil_payment_order returned unsuccessful",
            supabaseClient: supabaseAdmin,
          });
        } catch (_) {}
      }
      return NextResponse.json(
        { error: fulfilRes?.error || "Payment fulfillment failed", code: fulfilRes?.code || "FULFILLMENT_FAILED" },
        { status: fulfilRes?.code === "PRO_REQUIRED" ? 403 : 400 }
      );
    }

    // Billing fact, server-side: the provider confirmed this order and this call is the one that flipped it to
    // paid. Every other route into a paid order (a retry, a second verify, the webhook arriving first) comes back
    // through already_paid / ORDER_INVALID_STATE above, so payment_completed lands exactly once per order.
    if (!(fulfilRes as any).already_paid) {
      const paidPlan = orderRow.addon_code || orderRow.plan_code || null;
      await capturePaymentEvent({
        distinctId: user.id,
        event: "payment_completed",
        plan: paidPlan,
        kind: orderRow.addon_code ? "addon" : "plan",
        mode: serverMode,
        amountPaise: orderRow.amount_paise,
        currency: orderRow.currency,
        transactionKey: orderRow.provider_order_id || orderId,
        personProperties: paymentPersonProperties(paidPlan, new Date()),
        env: await getCloudflareEnv(),
      });
    }

    if (serverMode === "test") {
      return NextResponse.json({
        ...fulfilRes,
        success: true,
        testMode: true,
        isPro: false,
        orderId: orderRow.id,
        message: "Test payment successful (no Pro granted)",
      });
    }

    return NextResponse.json(fulfilRes);
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    return NextResponse.json(
      { error: err?.message || "Internal server error" },
      { status: 500 }
    );
  }
}
