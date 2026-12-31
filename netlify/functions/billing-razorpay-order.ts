import { createClient } from "@supabase/supabase-js";
import { emptyEnv } from "../../src/lib/api/envCheck";
import {
  resolveOrderPricing,
  normalizePlanCode,
} from "../../src/lib/billing/quota";
import { getServerEntitlement } from "../../src/lib/billing/serverEntitlement";
import { getRazorpayKeyMode } from "../../src/lib/billing/mode";
import { firstCheckoutRefusal, validateOfferForOrder, findOpenOfferOrder, reusableOfferOrder } from "../../src/lib/billing/offers";
import { getOwnedPlan, planRefusal } from "../../src/lib/billing/planEligibility";
import type { PlanCode } from "../../src/lib/billing/quota";
import { verifyUserNotBanned } from "../../src/lib/admin/auth";
import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { safeLog } from "./_logger";
import { checkSharedRateLimitStrict } from "./_sharedRateLimit";

const CORS_OPTIONS = {
  allowedMethods: "POST, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export interface BillingOrderDeps {
  getSupabaseAdmin?: () => any;
  getServerEntitlement?: (userId: string) => Promise<any>;
  verifyUserNotBanned?: (supabaseAdmin: any, userId: string, metadata?: any) => Promise<any>;
  checkAddonEligibility?: (userId: string) => Promise<boolean>;
  fetchFn?: typeof fetch;
  isProductionHost?: boolean;
  checkRateLimit?: (
    key: string,
    maxRequests: number,
    windowSeconds: number,
    options?: any
  ) => Promise<any>;
}

function isProductionHost(event: any, deps?: BillingOrderDeps): boolean {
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

  // 1. Canonical Host header (must not be overridden by caller-supplied forwarding headers)
  const hostHeader = headers.host || headers.Host;
  if (hostHeader) {
    const parts = hostHeader.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  // 2. Canonical request rawUrl
  if (event?.rawUrl) {
    try {
      const url = new URL(event.rawUrl);
      if (matchesProd(url.hostname) || matchesProd(url.host)) return true;
    } catch {
      // ignore
    }
  }

  // 3. Forwarded host headers (caller-supplied header must never override a production Host or URL)
  const xForwardedHost = headers["x-forwarded-host"] || headers["X-Forwarded-Host"];
  if (xForwardedHost) {
    const parts = xForwardedHost.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  // 4. Deployment environment hints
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
    throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-order")?.error ?? "Supabase service configuration missing");
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false },
  });
}

export function createHandler(deps: BillingOrderDeps = {}) {
  const adminGetter = deps.getSupabaseAdmin || getDefaultSupabaseAdmin;
  const entitlementChecker = deps.getServerEntitlement || getServerEntitlement;
  const fetchCaller = deps.fetchFn || fetch;

  return async function handler(event: any) {
    const preflight = handleCorsPreflight(event, CORS_OPTIONS);
    if (preflight) return preflight;

    const headers = {
      "Content-Type": "application/json",
      ...buildCorsHeaders(event, CORS_OPTIONS),
    };

    if (event.httpMethod !== "POST") {
      return {
        statusCode: 405,
        headers,
        body: JSON.stringify({ error: "Method not allowed" }),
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

    try {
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
      } catch (err: any) {
        safeLog.error("[Netlify /billing-razorpay-order] Admin init error:", err);
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: "Supabase service configuration missing", ...(deps.getSupabaseAdmin ? null : emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Netlify /billing-razorpay-order")) }),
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

      // Server-authoritative mode & key validation (Audit Blocker B2)
      // 1. Explicit env var RAZORPAY_MODE is strictly required: allowed values "test" or "live".
      // If unset or any other value, return 503 with generic config error (never env var name or value).
      const configuredMode = process.env.RAZORPAY_MODE;
      if (configuredMode !== "test" && configuredMode !== "live") {
        safeLog.error(
          "[Netlify /billing-razorpay-order] Payment configuration error: invalid or missing mode"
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

      const keyId = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID;
      const keySecret = process.env.RAZORPAY_KEY_SECRET;

      if (!keyId || !keySecret) {
        const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"], "Netlify /billing-razorpay-order");
        if (!empty) safeLog.error(
          "[Netlify /billing-razorpay-order] Payment configuration error: missing credentials"
        );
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

      // 2. Mode must match configured key prefix:
      // RAZORPAY_MODE=test requires an rzp_test_ key
      // RAZORPAY_MODE=live requires an rzp_live_ key
      // Any mismatch returns the same 503 config error.
      const resolvedMode = getRazorpayKeyMode(keyId);
      const expectedPrefix = configuredMode === "test" ? "rzp_test_" : "rzp_live_";
      if (!keyId.startsWith(expectedPrefix) || resolvedMode !== configuredMode) {
        safeLog.error(
          "[Netlify /billing-razorpay-order] Payment configuration error: key prefix does not match configured mode"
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

      // 3. On production host (careermonke.com and www.careermonke.com), refuse rzp_test_ keys even if RAZORPAY_MODE=test.
      if (
        isProductionHost(event, deps) &&
        (keyId.startsWith("rzp_test_") || configuredMode === "test")
      ) {
        safeLog.error(
          "[Netlify /billing-razorpay-order] FATAL CONFIGURATION ERROR: Razorpay test keys refused on production host"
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

      let body: any = {};
      if (event.body) {
        try {
          body = typeof event.body === "string" ? JSON.parse(event.body) : event.body;
        } catch {
          return {
            statusCode: 400,
            headers,
            body: JSON.stringify({ error: "Invalid JSON request body" }),
          };
        }
      }

      const pricing = resolveOrderPricing({
        planCode: body.planCode,
        planId: body.planId || (!body.addonCode && !body.planCode ? "monthly" : undefined),
        addonCode: body.addonCode,
      });

      if (!pricing) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Invalid plan or addon code" }),
        };
      }

      // Fail-closed server ban check (verifyUserNotBanned / blocked_users) for both plans and add-ons
      const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
      const banCheck = await banChecker(supabaseAdmin, user.id, user.user_metadata);
      if (banCheck?.isBlocked) {
        return {
          statusCode: banCheck.isServiceUnavailable ? 503 : 403,
          headers,
          body: JSON.stringify({
            error: banCheck.error || "Account suspended. Access revoked by administrator.",
            code: "USER_BLOCKED",
          }),
        };
      }

      // A plan purchase must be an upgrade: same plan or a lower one is refused while a plan is active (fail closed).
      if (pricing.type === "plan") {
        const owned = await getOwnedPlan(supabaseAdmin, user.id);
        if (!owned.ok) {
          return {
            statusCode: 503,
            headers,
            body: JSON.stringify({ error: "Could not verify your current plan. Please try again shortly.", code: "PLAN_CHECK_UNAVAILABLE" }),
          };
        }
        const refusal = planRefusal(owned.plan, pricing.code as PlanCode);
        if (refusal) {
          return {
            statusCode: 409,
            headers,
            body: JSON.stringify({
              error: refusal === "PLAN_ALREADY_OWNED" ? "You already have this plan" : "You already have a higher plan",
              code: refusal,
            }),
          };
        }
      }

      // Add-ons require active Pro subscription (aligned with fulfillment SQL)
      if (pricing.type === "addon") {
        // Pre-charge eligibility check: status active/trialing AND current_period_end not null and in future
        let isEligible = false;
        if (deps.checkAddonEligibility) {
          isEligible = Boolean(await deps.checkAddonEligibility(user.id));
        } else {
          // Direct query on subscriptions table matching fulfillment SQL
          let checkedDb = false;
          if (supabaseAdmin?.from) {
            try {
              const { data: sub, error } = await supabaseAdmin
                .from("subscriptions")
                .select("status, current_period_end")
                .eq("user_id", user.id)
                .order("created_at", { ascending: false })
                .limit(1)
                .maybeSingle();

              if (!error && sub) {
                checkedDb = true;
                const isStatusValid = sub.status === "active" || sub.status === "trialing";
                if (isStatusValid && sub.current_period_end) {
                  const periodEnd = new Date(sub.current_period_end);
                  if (!isNaN(periodEnd.getTime()) && periodEnd.getTime() > Date.now()) {
                    isEligible = true;
                  }
                }
              } else if (error) {
                checkedDb = true;
              }
            } catch {
              // fall through
            }
          }

          if (!checkedDb && typeof entitlementChecker === "function") {
            try {
              const ent = await entitlementChecker(user.id);
              if (
                ent?.isPro &&
                !ent.inGracePeriod &&
                ent.status !== "in_grace_period" &&
                (ent.status === "active" || ent.status === "trialing") &&
                ent.expirationDate
              ) {
                const expDate = new Date(ent.expirationDate);
                if (!isNaN(expDate.getTime()) && expDate.getTime() > Date.now()) {
                  isEligible = true;
                }
              }
            } catch {
              // isEligible remains false
            }
          }
        }

        if (!isEligible) {
          return {
            statusCode: 403,
            headers,
            body: JSON.stringify({
              error: "Active Pro subscription required to activate add-on credits",
              code: "PRO_REQUIRED",
            }),
          };
        }
      }

      // Rate limit NEW order creation only (fail-closed shared store; engineering default
      // aligned with the existing AI strict per-user limit - not a user-facing policy).
      // Runs after auth and all validation, BEFORE any Razorpay order creation or
      // payment_orders insert. No dedupe/idempotency semantics: allowed requests proceed
      // exactly as before.
      const rateLimitChecker = deps.checkRateLimit || checkSharedRateLimitStrict;
      const orderRateLimit = await rateLimitChecker(`billing_order:user:${user.id}`, 10, 60, {
        client: supabaseAdmin,
      });
      if (!orderRateLimit.allowed) {
        if (orderRateLimit.source === "unavailable") {
          safeLog.error(
            "[Netlify /billing-razorpay-order] Order rate limit store unavailable; failing closed"
          );
          return {
            statusCode: 503,
            headers: { ...headers, "Retry-After": "30" },
            body: JSON.stringify({
              error: "Order rate limiting is temporarily unavailable. Please try again shortly.",
              code: "RATE_LIMIT_UNAVAILABLE",
            }),
          };
        }
        const retryAfter = Math.max(1, Math.ceil(orderRateLimit.retryAfter || 0));
        return {
          statusCode: 429,
          headers: { ...headers, "Retry-After": String(retryAfter) },
          body: JSON.stringify({
            error: "Too many order attempts. Please wait before trying again.",
            code: "RATE_LIMITED",
          }),
        };
      }

      // First-payment offer: same server-side validation as the Next route; any failure refuses the order.
      let amountInPaise = pricing.amount_paise;
      let appliedOffer: { offerId: string; percent: number } | null = null;
      if (body.offerId !== undefined && body.offerId !== null && body.offerId !== "") {
        const offerCheck = await validateOfferForOrder(supabaseAdmin, user.id, body.offerId, pricing);
        if (!offerCheck.ok) {
          return {
            statusCode: offerCheck.status,
            headers,
            body: JSON.stringify({ error: "This offer cannot be applied to this order", code: offerCheck.code }),
          };
        }
        const open = await findOpenOfferOrder(supabaseAdmin, offerCheck.offerId, pricing.code, user.id);
        if (!open.ok) {
          return {
            statusCode: 503,
            headers,
            body: JSON.stringify({ error: "Offer is temporarily unavailable", code: "OFFER_UNAVAILABLE" }),
          };
        }
        if (open.exists) {
          const reuse = reusableOfferOrder(open.order, offerCheck.amountPaise, resolvedMode);
          if (reuse) {
            return {
              statusCode: 200,
              headers,
              body: JSON.stringify({
                orderId: reuse.provider_order_id,
                amount: reuse.amount_paise,
                currency: reuse.currency || pricing.currency,
                keyId,
              }),
            };
          }
          return {
            statusCode: 409,
            headers,
            body: JSON.stringify({ error: "An order for this offer is already in progress", code: "OFFER_ORDER_PENDING" }),
          };
        }
        amountInPaise = offerCheck.amountPaise;
        appliedOffer = { offerId: offerCheck.offerId, percent: offerCheck.percent };
      } else if (pricing.type === "plan") {
        // The first checkout needs a spin or a promo code (owner, 31 Dec 2026). This handler does not read codes, so
        // here a code alone does not open the checkout.
        const gate = await firstCheckoutRefusal(supabaseAdmin, user.id);
        if (gate) return { statusCode: gate.status, headers, body: JSON.stringify({ error: gate.error, code: gate.code }) };
      }
      const currency = pricing.currency;
      const receipt = `rcpt_${user.id.slice(0, 8)}_${Date.now()}`;

      const credentials = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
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
          },
        }),
      });

      if (!rzpRes.ok) {
        const err = await rzpRes.json().catch(() => ({}));
        return {
          statusCode: rzpRes.status || 500,
          headers,
          body: JSON.stringify({
            error: err.error?.description || "Failed to create Razorpay order",
          }),
        };
      }

      const orderData: any = await rzpRes.json();

      // Record in payment_orders table with status 'created' and resolved server mode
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
        return {
          statusCode: 409,
          headers,
          body: JSON.stringify({ error: "An order for this offer is already in progress", code: "OFFER_ORDER_PENDING" }),
        };
      }
      if (insertErr) {
        safeLog.error("[Netlify /billing-razorpay-order] payment_orders insert failed:", insertErr);
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({
            error: "Failed to initialize order tracking. Please try again.",
            code: "ORDER_RECORD_FAILED",
          }),
        };
      }

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          orderId: orderData.id,
          amount: orderData.amount,
          currency: orderData.currency,
          keyId,
        }),
      };
    } catch (err: any) {
      safeLog.error("[Netlify /billing-razorpay-order]", err);
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: err?.message || "Internal server error" }),
      };
    }
  };
}

export const handler = createHandler();
