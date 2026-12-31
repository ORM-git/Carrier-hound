import { createClient } from "@supabase/supabase-js";
import { emptyEnv } from "../../src/lib/api/envCheck";
import { getRazorpayKeyMode } from "../../src/lib/billing/mode";
import { normalizePlanCode, mapPlanIdToCode, type PlanCode } from "../../src/lib/billing/quota";
import { firstCheckoutRefusal } from "../../src/lib/billing/offers";
import { planRefusal } from "../../src/lib/billing/planEligibility";
import { getAutoRenewPlan } from "../../src/lib/billing/autorenewPlans";
import {
  KeyMode,
  MandateDecision,
  PendingMandateOrder,
  mandateExpireBy,
  recoverFromPendingConflict,
  resolvePendingMandates,
} from "../../src/lib/billing/pendingMandate";
import { verifyUserNotBanned } from "../../src/lib/admin/auth";
import { singleFlight } from "../../src/lib/cache/singleFlight";
import { validateRazorpayPlan } from "../../src/lib/billing/validatePlan";
import { ensureOrderConsent } from "../../src/lib/billing/orderConsent";
import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { safeLog } from "./_logger";

const CORS_OPTIONS = {
  allowedMethods: "POST, DELETE, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export interface BillingSubscriptionDeps {
  getSupabaseAdmin?: () => any;
  verifyUserNotBanned?: (supabaseAdmin: any, userId: string, metadata?: any) => Promise<any>;
  getServerEntitlement?: (userId: string) => Promise<any>;
  fetchFn?: typeof fetch;
  isProductionHost?: boolean;
  configuredMode?: "test" | "live";
}

function isProductionHost(event: any, deps?: BillingSubscriptionDeps): boolean {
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

  const headers = event?.headers || {};

  const hostHeader = headers.host || headers.Host;
  if (hostHeader) {
    const parts = hostHeader.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  if (event?.rawUrl) {
    try {
      const url = new URL(event.rawUrl);
      if (matchesProd(url.hostname) || matchesProd(url.host)) return true;
    } catch {
      // ignore
    }
  }

  const xForwardedHost = headers["x-forwarded-host"] || headers["X-Forwarded-Host"];
  if (xForwardedHost) {
    const parts = xForwardedHost.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  const envUrls = [process.env.NEXT_PUBLIC_SITE_URL, process.env.URL, process.env.SITE_URL];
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

function getDefaultSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-subscription")?.error ?? "Supabase service configuration missing");
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });
}

export function createHandler(deps: BillingSubscriptionDeps = {}) {
  const adminGetter = deps.getSupabaseAdmin || getDefaultSupabaseAdmin;
  const fetchCaller = deps.fetchFn || fetch;

  return async function handler(event: any) {
    const preflight = handleCorsPreflight(event, CORS_OPTIONS);
    if (preflight) return preflight;

    const headers = {
      "Content-Type": "application/json",
      ...buildCorsHeaders(event, CORS_OPTIONS),
    };

    if (event.httpMethod !== "POST" && event.httpMethod !== "DELETE") {
      return {
        statusCode: 405,
        headers,
        body: JSON.stringify({ error: "Method not allowed" }),
      };
    }

    try {
      let body: any = {};
      if (event.body) {
        try {
          body = typeof event.body === "string" ? JSON.parse(event.body) : event.body;
        } catch {}
      }

      const authHeader = event.headers?.authorization || event.headers?.Authorization;
      if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return {
          statusCode: 401,
          headers,
          body: JSON.stringify({ error: "Missing or invalid authorization header" }),
        };
      }

      const token = authHeader.replace("Bearer ", "").trim();
      let supabaseAdmin: any;
      try {
        supabaseAdmin = adminGetter();
      } catch {
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: "Supabase service configuration missing", ...(deps.getSupabaseAdmin ? null : emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-subscription")) }),
        };
      }

      const {
        data: { user },
        error: userError,
      } = await supabaseAdmin.auth.getUser(token);

      if (userError || !user) {
        return {
          statusCode: 401,
          headers,
          body: JSON.stringify({ error: "Invalid user session token" }),
        };
      }

      const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
      const banResult = await banChecker(supabaseAdmin, user.id, user.user_metadata);
      if (banResult.isBlocked) {
        return {
          statusCode: 403,
          headers,
          body: JSON.stringify({ error: "Account suspended", code: "USER_BLOCKED" }),
        };
      }

      // Handle Cancellation action (POST with action: "cancel" or DELETE)
      if (event.httpMethod === "DELETE" || body?.action === "cancel") {
        const { data: sub, error: subError } = await supabaseAdmin
          .from("subscriptions")
          .select("id, user_id, subscription_id, status, cancel_at_period_end, current_period_end, metadata")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (subError) {
          safeLog.error("[Netlify /subscription cancel] Failed to query subscription:", subError);
          return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: "Failed to query subscription", code: "DATABASE_ERROR" }),
          };
        }

        if (!sub || (sub.status !== "active" && sub.status !== "trialing" && sub.status !== "in_grace_period")) {
          return {
            statusCode: 404,
            headers,
            body: JSON.stringify({ error: "No active subscription found to cancel", code: "NO_ACTIVE_SUBSCRIPTION" }),
          };
        }

        if (sub.cancel_at_period_end) {
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              success: true,
              cancelAtPeriodEnd: true,
              currentPeriodEnd: sub.current_period_end,
              message: "Subscription is already set to cancel at the end of the billing period",
            }),
          };
        }

        const rzpSubId = sub.subscription_id || sub.metadata?.razorpay_subscription_id;

        // Fail-closed requirement: must be a recurring Razorpay subscription
        if (!rzpSubId || typeof rzpSubId !== "string" || !rzpSubId.startsWith("sub_")) {
          return {
            statusCode: 400,
            headers,
            body: JSON.stringify({
              error: "No active recurring subscription mandate found to cancel",
              code: "NOT_A_RECURRING_SUBSCRIPTION",
            }),
          };
        }

        const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID;
        const keySecret = process.env.RAZORPAY_KEY_SECRET;

        // Fail closed if payment credentials are not configured: keep DB unchanged
        if (!keyId || !keySecret) {
          const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "Netlify /billing-razorpay-subscription");
          if (!empty) safeLog.error("[Netlify /subscription cancel] Missing Razorpay credentials");
          return {
            statusCode: 503,
            headers,
            body: JSON.stringify({
              error: "Payment gateway credentials are not configured",
              code: "RAZORPAY_CONFIG_ERROR",
              ...empty,
            }),
          };
        }

        const credentials = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
        const timeoutMs = (deps as any)?.timeoutMs ?? 10000;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        let rzpCancelRes: Response;
        try {
          rzpCancelRes = await fetchCaller(
            `https://api.razorpay.com/v1/subscriptions/${encodeURIComponent(rzpSubId)}/cancel`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Basic ${credentials}`,
              },
              body: JSON.stringify({ cancel_at_cycle_end: 1 }),
              signal: controller.signal,
            }
          );
        } catch (callErr: any) {
          clearTimeout(timer);
          const isTimeout =
            callErr?.name === "AbortError" ||
            callErr?.message?.toLowerCase().includes("timeout") ||
            callErr?.message?.toLowerCase().includes("abort");

          safeLog.error(
            "[Netlify /subscription cancel] Razorpay cancel API network error or timeout (DB state kept intact):",
            callErr
          );

          return {
            statusCode: isTimeout ? 504 : 502,
            headers,
            body: JSON.stringify({
              error: isTimeout
                ? "Payment gateway cancellation request timed out. Please try again."
                : "Failed to communicate with payment gateway. Please try again.",
              code: isTimeout ? "GATEWAY_TIMEOUT" : "GATEWAY_ERROR",
            }),
          };
        } finally {
          clearTimeout(timer);
        }

        // Fail closed on non-2xx response: do NOT mark in DB
        if (!rzpCancelRes.ok) {
          const rzpErr = await rzpCancelRes.json().catch(() => ({}));
          safeLog.error(
            "[Netlify /subscription cancel] Razorpay API rejected subscription cancellation (DB state kept intact):",
            { status: rzpCancelRes.status, error: rzpErr }
          );

          return {
            statusCode: 502,
            headers,
            body: JSON.stringify({
              error:
                rzpErr?.error?.description ||
                "Payment gateway rejected subscription cancellation. Please try again.",
              code: "RAZORPAY_CANCEL_FAILED",
              gatewayStatus: rzpCancelRes.status,
            }),
          };
        }

        // ONLY after Razorpay confirms cancellation: update DB
        const nowIso = new Date().toISOString();
        const updatedMetadata = {
          ...(sub.metadata || {}),
          cancel_at_cycle_end: true,
          cancelled_at: nowIso,
        };

        const { error: updateErr } = await supabaseAdmin
          .from("subscriptions")
          .update({
            cancel_at_period_end: true,
            updated_at: nowIso,
            metadata: updatedMetadata,
          })
          .eq("id", sub.id);

        if (updateErr) {
          safeLog.error("[Netlify /subscription cancel] DB update failed after Razorpay confirmed cancel:", updateErr);
          return {
            statusCode: 500,
            headers,
            body: JSON.stringify({ error: "Failed to update subscription cancellation in database", code: "DATABASE_ERROR" }),
          };
        }

        safeLog.info(
          "[Netlify /subscription cancel] Subscription cancelled confirmed by Razorpay and updated in DB:",
          JSON.stringify({
            userId: user.id,
            subscriptionId: rzpSubId,
          })
        );

        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            success: true,
            cancelAtPeriodEnd: true,
            currentPeriodEnd: sub.current_period_end,
            message: "Subscription will cancel at the end of the current billing period",
          }),
        };
      }

      // 1. Feature Flag Checks: NEXT_PUBLIC_AUTORENEW_ENABLED and NEXT_PUBLIC_BILLING_ENABLED
      if (process.env.NEXT_PUBLIC_AUTORENEW_ENABLED !== "true") {
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Auto-renew subscriptions are currently unavailable",
            code: "AUTORENEW_DISABLED",
          }),
        };
      }

      if (process.env.NEXT_PUBLIC_BILLING_ENABLED !== "true") {
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Billing is currently unavailable",
            code: "BILLING_DISABLED",
          }),
        };
      }

      // Mode and key validation
      const configuredMode = process.env.RAZORPAY_MODE || (deps.configuredMode ?? "test");
      if (configuredMode !== "test" && configuredMode !== "live") {
        safeLog.error("[Netlify /billing-razorpay-subscription] Invalid or missing RAZORPAY_MODE");
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Payment configuration error",
            code: "RAZORPAY_CONFIG_ERROR",
          }),
        };
      }

      const keyId =
        process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID;
      const keySecret = process.env.RAZORPAY_KEY_SECRET;

      if (!keyId || !keySecret) {
        const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "Netlify /billing-razorpay-subscription");
        if (!empty) safeLog.error("[Netlify /billing-razorpay-subscription] Missing Razorpay credentials");
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Payment configuration error",
            code: "RAZORPAY_CONFIG_ERROR",
            ...empty,
          }),
        };
      }

      const resolvedMode = getRazorpayKeyMode(keyId);
      const expectedPrefix = configuredMode === "test" ? "rzp_test_" : "rzp_live_";
      if (!keyId.startsWith(expectedPrefix) || resolvedMode !== configuredMode) {
        safeLog.error(
          "[Netlify /billing-razorpay-subscription] Key prefix does not match configured mode"
        );
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Payment configuration error",
            code: "RAZORPAY_CONFIG_ERROR",
          }),
        };
      }

      if (
        isProductionHost(event, deps) &&
        (keyId.startsWith("rzp_test_") || configuredMode === "test")
      ) {
        safeLog.error(
          "[Netlify /billing-razorpay-subscription] FATAL: Razorpay test keys refused on production host"
        );
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Payment configuration error",
            code: "RAZORPAY_CONFIG_ERROR",
          }),
        };
      }

      // Plan code validation: weekly Rs 399, monthly Rs 799, quarterly Rs 2,199
      const rawPlan = body?.planCode || body?.planId || "monthly";
      const planCode = normalizePlanCode(rawPlan);
      const autoRenewPlan = getAutoRenewPlan(planCode);

      if (!planCode || !autoRenewPlan) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({
            error: "Auto-renew is supported only for the weekly, monthly and quarterly plans",
            code: "UNSUPPORTED_PLAN",
          }),
        };
      }

      // Explicit auto-renew consent validation (Blocker 2)
      const consent = body?.consent;
      if (
        !consent ||
        typeof consent !== "object" ||
        consent.agreed !== true ||
        typeof consent.version !== "string" ||
        !consent.version.trim() ||
        typeof consent.timestamp !== "string" ||
        Number.isNaN(Date.parse(consent.timestamp))
      ) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({
            error: "Explicit auto-renew consent is required to create a subscription",
            code: "CONSENT_REQUIRED",
          }),
        };
      }

      const consentTimestampMs = Date.parse(consent.timestamp);
      if (
        consentTimestampMs > Date.now() + 5 * 60 * 1000 ||
        consentTimestampMs < Date.now() - 24 * 60 * 60 * 1000
      ) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({
            error: "Invalid consent timestamp",
            code: "INVALID_CONSENT_TIMESTAMP",
          }),
        };
      }

      // This handler does not check or record a wheel offer, so a request that carries one is refused. The Next.js route
      // is the only place an offer checkout is created.
      const rawOfferId = (body as any)?.offerId;
      if (rawOfferId !== undefined && rawOfferId !== null && String(rawOfferId).trim() !== "") {
        safeLog.warn(
          "[Netlify /billing-razorpay-subscription] refused a checkout carrying an offerId: this handler cannot price it"
        );
        return {
          statusCode: 409,
          headers,
          body: JSON.stringify({
            error: "This offer cannot be used here. Please reload the page and try again.",
            code: "OFFER_NOT_SUPPORTED",
          }),
        };
      }

      // The first checkout needs a spin or a promo code (owner, 31 Dec 2026), the same rule as the Next.js route.
      const gate = await firstCheckoutRefusal(supabaseAdmin, user.id);
      if (gate) return { statusCode: gate.status, headers, body: JSON.stringify({ error: gate.error, code: gate.code }) };

      // The page states the amount it showed. If that is not the amount this handler will charge, refuse: consent given
      // for one price never authorises another. An absent statement is the old page, which showed the plan price.
      const statedPaise = Number((consent as any)?.recurring_paise);
      const statedAmount = Number.isFinite(statedPaise) && statedPaise > 0 ? Math.round(statedPaise) : null;
      if (statedAmount !== null && statedAmount !== autoRenewPlan.amountPaise) {
        safeLog.warn(
          "[Netlify /billing-razorpay-subscription] refused a checkout whose stated amount is not the amount charged",
          { statedAmount, amountInPaise: autoRenewPlan.amountPaise }
        );
        return {
          statusCode: 409,
          headers,
          body: JSON.stringify({
            error: "The price on this page has changed. Please review it and try again.",
            code: "CONSENT_AMOUNT_MISMATCH",
          }),
        };
      }

      const consentRecord: Record<string, any> = {
        agreed: true,
        version: consent.version.trim(),
        timestamp: new Date(consentTimestampMs).toISOString(),
        recorded_at: new Date().toISOString(),
      };

      // Plan ID from environment variables only — NEVER hardcoded
      const razorpayPlanId = process.env[autoRenewPlan.envVar];

      if (!razorpayPlanId || !razorpayPlanId.trim()) {
        const empty = emptyEnv([autoRenewPlan.envVar], "Netlify /billing-razorpay-subscription");
        if (!empty) safeLog.error(
          `[Netlify /billing-razorpay-subscription] ${autoRenewPlan.envVar} missing`
        );
        return {
          statusCode: 503,
          headers,
          body: JSON.stringify({
            error: "Subscription plan is not configured on server",
            code: "PLAN_NOT_CONFIGURED",
            ...empty,
          }),
        };
      }

      // Validate plan attributes from Razorpay API before use (Blocker 4)
      const planValidation = await validateRazorpayPlan(
        razorpayPlanId,
        keyId,
        keySecret,
        { fetchFn: deps.fetchFn, timeoutMs: (deps as any)?.planValidationTimeoutMs, expected: autoRenewPlan }
      );

      if (!planValidation.valid) {
        safeLog.error(
          "[Netlify /billing-razorpay-subscription] Razorpay plan validation failed:",
          planValidation.error
        );
        return {
          statusCode: planValidation.code === "PLAN_NOT_CONFIGURED" ? 503 : 502,
          headers,
          body: JSON.stringify({
            error: planValidation.error || "Subscription plan validation failed",
            code: planValidation.code || "PLAN_INVALID",
          }),
        };
      }

      const amountInPaise = autoRenewPlan.amountPaise;

      // The amount every renewal is charged, recorded on the consent: a consent is a statement about a price, and the
      // Next.js route writes the same field.
      consentRecord.recurring_paise = amountInPaise;
      const totalCount = autoRenewPlan.totalCount;

      // Single flight coalescing
      const flightKey = `sub_create:${user.id}:${planCode}`;
      return await singleFlight(flightKey, async () => {
        const { data: existingSub } = await supabaseAdmin
          .from("subscriptions")
          .select("id, status, current_period_end, subscription_id, metadata, plan_id")
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        const periodEnd = existingSub?.current_period_end
          ? new Date(existingSub.current_period_end)
          : null;
        const isActiveAndValid =
          existingSub?.status === "active" &&
          periodEnd &&
          periodEnd.getTime() > Date.now();

        // A bound mandate in grace (Razorpay "pending") still retries charges, so it blocks a new one too
        const hasActiveRecurringMandate =
          (isActiveAndValid || existingSub?.status === "in_grace_period") &&
          typeof existingSub?.subscription_id === "string" &&
          existingSub.subscription_id.startsWith("sub_");

        if (hasActiveRecurringMandate) {
          return {
            statusCode: 409,
            headers,
            body: JSON.stringify({
              error: "You already have an active subscription.",
              code: "ACTIVE_SUBSCRIPTION_EXISTS",
            }),
          };
        }

        // No same-plan or lower-plan purchase while a higher or equal plan is live (upgrades stay allowed).
        // "Live" = active or trialing and the period end is in the future, the same rule as the order route.
        const isLiveOrTrialing =
          (existingSub?.status === "active" || existingSub?.status === "trialing") &&
          periodEnd &&
          periodEnd.getTime() > Date.now();
        if (isLiveOrTrialing && typeof existingSub?.plan_id === "string" && existingSub.plan_id) {
          const refusal = planRefusal(
            { code: mapPlanIdToCode(existingSub.plan_id), expiresAt: periodEnd!.toISOString() },
            planCode as PlanCode
          );
          if (refusal) {
            return {
              statusCode: 409,
              headers,
              body: JSON.stringify({ error: "This plan is not available for your current plan.", code: refusal }),
            };
          }
        }

        const gateway = { keyId, keySecret, fetchFn: fetchCaller };

        const reuseResponse = async (order: PendingMandateOrder) => {
          if (!(await ensureOrderConsent(supabaseAdmin, user.id, order, consentRecord))) {
            safeLog.error("[Netlify /billing-razorpay-subscription] Failed to record consent on reused pending order");
            return {
              statusCode: 500,
              headers,
              body: JSON.stringify({
                error: "Failed to record subscription consent. Please try again.",
                code: "CONSENT_RECORD_FAILED",
              }),
            };
          }
          safeLog.info("[Netlify /billing-razorpay-subscription] Reusing existing pending mandate:", order.provider_order_id);
          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({
              subscriptionId: order.provider_order_id,
              keyId,
              planId: razorpayPlanId.trim(),
              planCode,
              status: "created",
              reused: true,
            }),
          };
        };
        const conflictResponse = (d: Extract<MandateDecision, { kind: "conflict" }>) => ({
          statusCode: d.status,
          headers,
          body: JSON.stringify({ error: d.error, code: d.code }),
        });

        // One pending mandate per user across plans: same plan reuses it, a different plan gets 409
        const keyMode = resolvedMode as KeyMode; // checked equal to configuredMode (test | live) above
        const decision = await resolvePendingMandates({
          supabaseAdmin,
          userId: user.id,
          planCode,
          mode: keyMode,
          // The plan this handler creates against and the amount it charges: a pending row is reused only for the
          // same terms, and a row written here carries the plan id the Next.js route also compares.
          razorpayPlanId: razorpayPlanId.trim(),
          amountPaise: amountInPaise,
          gateway,
        });
        if (decision.kind === "conflict") {
          safeLog.warn("[Netlify /billing-razorpay-subscription] Create refused by pending-mandate check:", decision.code);
          return conflictResponse(decision);
        }
        if (decision.kind === "reuse") {
          return await reuseResponse(decision.order);
        }

        // expire_by bounds how long this mandate can be authorised
        const expireBy = mandateExpireBy();
        const credentials = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
        const rzpRes = await fetchCaller("https://api.razorpay.com/v1/subscriptions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Basic ${credentials}`,
          },
          body: JSON.stringify({
            plan_id: razorpayPlanId.trim(),
            total_count: totalCount,
            expire_by: expireBy,
            customer_notify: 1,
            notes: {
              user_id: user.id,
              email: user.email || "",
              plan_code: planCode,
            },
          }),
        });

        if (!rzpRes.ok) {
          const err = await rzpRes.json().catch(() => ({}));
          safeLog.error(
            "[Netlify /billing-razorpay-subscription] Failed to create Razorpay subscription:",
            err
          );
          return {
            statusCode: rzpRes.status || 502,
            headers,
            body: JSON.stringify({
              error: err?.error?.description || "Failed to initialize payment gateway subscription",
              code: "RAZORPAY_SUBSCRIPTION_ERROR",
            }),
          };
        }

        const subscriptionData: any = await rzpRes.json();

        const { error: orderInsertErr } = await supabaseAdmin
          .from("payment_orders")
          .insert({
            user_id: user.id,
            provider: "razorpay",
            provider_order_id: subscriptionData.id,
            plan_code: planCode,
            amount_paise: amountInPaise,
            currency: "INR",
            status: "created",
            mode: resolvedMode,
            metadata: {
              consent: consentRecord,
              expire_by: expireBy,
              // Which Razorpay plan this mandate was created against, so a pending checkout is reused only for the
              // same one. The Next.js route writes the same field.
              razorpay_plan_id: razorpayPlanId.trim(),
            },
          });

        if (orderInsertErr) {
          if (
            orderInsertErr.code === "23505" ||
            orderInsertErr.message?.includes("duplicate") ||
            orderInsertErr.message?.includes("unique")
          ) {
            safeLog.warn(
              "[Netlify /billing-razorpay-subscription] Unique constraint collision on payment_orders; another pending mandate won the race:",
              orderInsertErr
            );
            const recovered = await recoverFromPendingConflict({
              supabaseAdmin,
              userId: user.id,
              planCode,
              mode: keyMode,
              orphanSubscriptionId: subscriptionData.id,
              razorpayPlanId: razorpayPlanId.trim(),
              amountPaise: amountInPaise,
              gateway,
            });
            if (recovered.kind === "reuse") {
              return await reuseResponse(recovered.order);
            }
            return conflictResponse(recovered as Extract<MandateDecision, { kind: "conflict" }>);
          }

          safeLog.error(
            "[Netlify /billing-razorpay-subscription] Failed to insert pending subscription:",
            orderInsertErr
          );
          return {
            statusCode: 500,
            headers,
            body: JSON.stringify({
              error: "Failed to initialize subscription tracking. Please try again.",
              code: "SUBSCRIPTION_RECORD_FAILED",
            }),
          };
        }

        if (existingSub) {
          const { error: updateErr } = await supabaseAdmin
            .from("subscriptions")
            .update({
              updated_at: new Date().toISOString(),
              metadata: {
                ...(existingSub.metadata || {}),
                pending_subscription_id: subscriptionData.id,
                pending_plan_code: planCode,
                pending_mode: resolvedMode,
                pending_created_at: new Date().toISOString(),
                pending_consent: consentRecord,
              },
            })
            .eq("user_id", user.id);

          if (updateErr) {
            safeLog.warn(
              "[Netlify /billing-razorpay-subscription] Failed to update pending subscription metadata:",
              updateErr
            );
          }
        }

        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({
            subscriptionId: subscriptionData.id,
            keyId,
            planId: razorpayPlanId.trim(),
            planCode,
            status: subscriptionData.status,
          }),
        };
      });
    } catch (err: any) {
      safeLog.error("[Netlify /billing-razorpay-subscription]", err);
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: err?.message || "Internal server error" }),
      };
    }
  };
}

export const handler = createHandler();
