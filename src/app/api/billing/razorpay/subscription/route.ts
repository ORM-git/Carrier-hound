import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { normalizePlanCode, mapPlanIdToCode, type PlanCode } from "@/lib/billing/quota";
import { planRefusal } from "@/lib/billing/planEligibility";
import { getAutoRenewPlan } from "@/lib/billing/autorenewPlans";
import {
  KeyMode,
  MandateDecision,
  PendingMandateOrder,
  mandateExpireBy,
  recoverFromPendingConflict,
  resolvePendingMandates,
} from "@/lib/billing/pendingMandate";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";
import { singleFlight } from "@/lib/cache/singleFlight";
import { handleSubscriptionCancellation } from "@/lib/billing/subscriptionCancellation";
import { validateRazorpayPlan } from "@/lib/billing/validatePlan";
import { ensureOrderConsent } from "@/lib/billing/orderConsent";
import { findOpenOfferOrder, validateOfferForOrder } from "@/lib/billing/offers";
import { cancelRazorpayMandate } from "@/lib/billing/pendingMandate";

const baseLog = createLogger({ context: { route: "/api/billing/razorpay/subscription" } });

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

  const hostHeader = getHeader("host");
  if (hostHeader) {
    const parts = hostHeader.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

  if (req?.url) {
    try {
      const url = new URL(req.url);
      if (matchesProd(url.hostname) || matchesProd(url.host)) return true;
    } catch {
      // ignore
    }
  }

  const xForwardedHost = getHeader("x-forwarded-host");
  if (xForwardedHost) {
    const parts = xForwardedHost.split(",");
    for (const part of parts) {
      if (matchesProd(part)) return true;
    }
  }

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

export async function POST(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);

  try {
    // Check if this is an explicit cancellation request
    let bodyText = "";
    try {
      bodyText = await req.clone().text();
    } catch {}

    let bodyJson: any = {};
    if (bodyText) {
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {}
    }

    if (bodyJson?.action === "cancel") {
      return await handleSubscriptionCancellation(req, deps, cfEnv, log);
    }

    // 1. Feature Flag Checks: NEXT_PUBLIC_AUTORENEW_ENABLED and NEXT_PUBLIC_BILLING_ENABLED
    if (getRuntimeEnv("NEXT_PUBLIC_AUTORENEW_ENABLED", cfEnv) !== "true") {
      return NextResponse.json(
        { error: "Auto-renew subscriptions are currently unavailable", code: "AUTORENEW_DISABLED" },
        { status: 503 }
      );
    }

    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      return NextResponse.json(
        { error: "Billing is currently unavailable", code: "BILLING_DISABLED" },
        { status: 503 }
      );
    }

    // 2. Authentication: requires valid Bearer token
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
        return NextResponse.json(
          { error: "Supabase service configuration missing" },
          { status: 500 }
        );
      }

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

    // 3. User Ban Check
    const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
    const banResult = await banChecker(supabaseAdmin, user.id, user.user_metadata);
    if (banResult.isBlocked) {
      return NextResponse.json({ error: "Account suspended", code: "USER_BLOCKED" }, { status: 403 });
    }

    // 4. Server-authoritative mode & key validation
    const configuredMode = getRuntimeEnv("RAZORPAY_MODE", cfEnv) || (deps.configuredMode ?? "test");
    if (configuredMode !== "test" && configuredMode !== "live") {
      log.error("Payment configuration error: mode absent or not test/live", {
        key: "RAZORPAY_MODE",
        state: configuredMode ? "unusable" : "absent",
      });
      return NextResponse.json(
        { error: "Payment configuration error", code: "RAZORPAY_CONFIG_ERROR" },
        { status: 503 }
      );
    }

    const keyId =
      getRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", cfEnv) ||
      getRuntimeEnv("RAZORPAY_KEY_ID", cfEnv);
    const keySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", cfEnv);

    if (!keyId || !keySecret) {
      log.error("Payment configuration error: gateway credentials absent", {
        key: !keyId ? "RAZORPAY_KEY_ID" : "RAZORPAY_KEY_SECRET",
        state: "absent",
      });
      return NextResponse.json(
        { error: "Payment configuration error", code: "RAZORPAY_CONFIG_ERROR" },
        { status: 503 }
      );
    }

    const resolvedMode = getRazorpayKeyMode(keyId);
    const expectedPrefix = configuredMode === "test" ? "rzp_test_" : "rzp_live_";
    if (!keyId.startsWith(expectedPrefix) || resolvedMode !== configuredMode) {
      log.error("Payment configuration error: key prefix does not match configured mode", {
        key: "NEXT_PUBLIC_RAZORPAY_KEY_ID",
        state: "prefix_mismatch",
        mode: configuredMode,
      });
      return NextResponse.json(
        { error: "Payment configuration error", code: "RAZORPAY_CONFIG_ERROR" },
        { status: 503 }
      );
    }

    if (
      isProductionHost(req, deps, cfEnv) &&
      (keyId.startsWith("rzp_test_") || configuredMode === "test")
    ) {
      log.error("FATAL CONFIGURATION ERROR: Razorpay test keys refused on production host", {
        key: "RAZORPAY_MODE",
        state: "test_on_production_host",
        mode: configuredMode,
      });
      return NextResponse.json(
        { error: "Payment configuration error", code: "RAZORPAY_CONFIG_ERROR" },
        { status: 503 }
      );
    }

    // 5. Parse and validate plan code: weekly Rs 499, monthly Rs 799, quarterly Rs 1,799
    const rawPlan = bodyJson?.planCode || bodyJson?.planId || "monthly";
    const planCode = normalizePlanCode(rawPlan);
    const autoRenewPlan = getAutoRenewPlan(planCode);

    if (!planCode || !autoRenewPlan) {
      return NextResponse.json(
        {
          error: "Auto-renew is supported only for the weekly, monthly and quarterly plans",
          code: "UNSUPPORTED_PLAN",
        },
        { status: 400 }
      );
    }

    // 6. Explicit auto-renew consent validation (Blocker 2)
    const consent = bodyJson?.consent;
    if (
      !consent ||
      typeof consent !== "object" ||
      consent.agreed !== true ||
      typeof consent.version !== "string" ||
      !consent.version.trim() ||
      typeof consent.timestamp !== "string" ||
      Number.isNaN(Date.parse(consent.timestamp))
    ) {
      return NextResponse.json(
        {
          error: "Explicit auto-renew consent is required to create a subscription",
          code: "CONSENT_REQUIRED",
        },
        { status: 400 }
      );
    }

    const consentTimestampMs = Date.parse(consent.timestamp);
    if (
      consentTimestampMs > Date.now() + 5 * 60 * 1000 ||
      consentTimestampMs < Date.now() - 24 * 60 * 60 * 1000
    ) {
      return NextResponse.json(
        {
          error: "Invalid consent timestamp",
          code: "INVALID_CONSENT_TIMESTAMP",
        },
        { status: 400 }
      );
    }

    // The Razorpay Offer, when one exists (owner, 30 Dec 2026). The app's own offer system discounts one-time
    // orders; a subscription charges the plan amount, so a discounted first payment is only possible with an offer
    // linked at create time. Absent means no offer, not an error - the same capability shape as the plan ids: the
    // route behaves exactly as it did before when the variable is unset.
    const razorpayOfferId = (
      getRuntimeEnv("RAZORPAY_AUTORENEW_OFFER_ID", cfEnv) ||
      process.env.RAZORPAY_AUTORENEW_OFFER_ID ||
      ""
    ).trim();

    // 7. Plan ID from environment variables only — NEVER hardcoded
    let razorpayPlanId =
      getRuntimeEnv(autoRenewPlan.envVar, cfEnv) ||
      process.env[autoRenewPlan.envVar];

    if (!razorpayPlanId || !razorpayPlanId.trim()) {
      log.error(`Payment configuration error: ${autoRenewPlan.envVar} env var missing`);
      return NextResponse.json(
        {
          error: "Subscription plan is not configured on server",
          code: "PLAN_NOT_CONFIGURED",
        },
        { status: 503 }
      );
    }

    // 7a. The wheel offer, when the page sends one (owner, 30 Dec 2026): the buyer subscribes to the discounted
    // Razorpay plan and every renewal is charged that same amount, so the discount is a plan and not an offer on
    // the first cycle. A claimed offer we cannot honour is a refusal, never a silent full-price charge.
    let chosenAmountPaise = autoRenewPlan.amountPaise;
    // Whether this checkout subscribes to the discounted plan, which bills daily 7 / 30 / 90 rather than the weekly
    // or monthly periods the full-price plans use.
    let usingDiscountedPlan = false;
    // The offer this checkout spends. It goes on the order row, the same link the one-time route writes, so the
    // database's one-open-order-per-offer rule covers subscriptions too.
    let appliedOfferId: string | null = null;
    const rawOfferId = (bodyJson as any)?.offerId;
    if (rawOfferId !== undefined && rawOfferId !== null && String(rawOfferId).trim() !== "") {
      const offerCheck = await validateOfferForOrder(supabaseAdmin, user.id, rawOfferId, {
        type: "plan",
        code: planCode,
        amount_paise: autoRenewPlan.amountPaise,
      });
      if (!offerCheck.ok) {
        log.warn("Subscription create refused: the claimed offer cannot be used", { code: offerCheck.code });
        return NextResponse.json(
          {
            error:
              offerCheck.code === "OFFER_USED"
                ? "Your offer was already used. The regular price applies."
                : offerCheck.code === "OFFER_EXPIRED"
                  ? "Your offer is no longer valid. The regular price applies."
                  : "This offer cannot be used for this plan. The regular price applies.",
            code: offerCheck.code,
          },
          { status: offerCheck.status }
        );
      }
      const discountedPlanId = (
        getRuntimeEnv(autoRenewPlan.discountedEnvVar, cfEnv) ||
        process.env[autoRenewPlan.discountedEnvVar] ||
        ""
      ).trim();
      if (!discountedPlanId) {
        log.error(`Payment configuration error: ${autoRenewPlan.discountedEnvVar} env var missing for a claimed offer`);
        return NextResponse.json(
          { error: "This offer cannot be used right now. Please try again later.", code: "OFFER_NOT_CONFIGURED" },
          { status: 503 }
        );
      }
      // The wheel's percentage is a display figure, not the price: the owner chose round numbers (499 is 37.5% off
      // 799 while the wheel says 40%). What decides is the amount the page states, checked against this plan's
      // configured discounted amount below - an exact match on the amount, never on a percentage.
      razorpayPlanId = discountedPlanId;
      chosenAmountPaise = autoRenewPlan.discountedAmountPaise;
      usingDiscountedPlan = true;
      appliedOfferId = offerCheck.offerId;
    }

    // The amount on the page has to be the amount we charge. A tick given for one price never authorises another.
    // A discounted checkout states its amount and it must match exactly; one that states nothing is refused rather
    // than charged at whatever the plan happens to be, because the page showed a price and we cannot check it.
    const statedPaise = Number((bodyJson?.consent as any)?.recurring_paise);
    const statedAmount = Number.isFinite(statedPaise) && statedPaise > 0 ? Math.round(statedPaise) : null;
    if (chosenAmountPaise !== autoRenewPlan.amountPaise && statedAmount === null) {
      return NextResponse.json(
        {
          error: "The price on this page could not be confirmed. Please reload and tick the box again.",
          code: "CONSENT_AMOUNT_MISMATCH",
        },
        { status: 409 }
      );
    }
    if (statedAmount !== null && statedAmount !== chosenAmountPaise) {
      return NextResponse.json(
        {
          error: "The price on this page has changed. Please review it and tick the box again.",
          code: "CONSENT_AMOUNT_MISMATCH",
        },
        { status: 409 }
      );
    }

    const consentRecord = {
      agreed: true,
      version: consent.version.trim(),
      timestamp: new Date(consentTimestampMs).toISOString(),
      recorded_at: new Date().toISOString(),
      // The amount every renewal is charged. Under a wheel offer this is the discounted amount, so the record
      // states the price the buyer actually consented to.
      recurring_paise: chosenAmountPaise,
    };

    // 8. Validate plan attributes from Razorpay API before use (Blocker 4)
    const planValidation = await validateRazorpayPlan(
      razorpayPlanId,
      keyId,
      keySecret,
      {
        fetchFn: deps.fetchFn,
        timeoutMs: deps.planValidationTimeoutMs,
        // The discounted plans are daily 7 / 30 / 90; the full-price plans keep the weekly or monthly pair they have.
        expected: { ...autoRenewPlan, amountPaise: chosenAmountPaise },
        // The discounted plans bill daily 7 / 30 / 90; the full-price plans keep the weekly or monthly pair they have.
        accept: usingDiscountedPlan
          ? { period: autoRenewPlan.discountedPeriod, interval: autoRenewPlan.discountedInterval }
          : undefined,
      }
    );

    if (!planValidation.valid) {
      log.error("Razorpay plan validation failed", {
        code: planValidation.code,
        error: planValidation.error,
      });
      return NextResponse.json(
        {
          error: planValidation.error || "Subscription plan validation failed",
          code: planValidation.code || "PLAN_INVALID",
        },
        { status: planValidation.code === "PLAN_NOT_CONFIGURED" ? 503 : 502 }
      );
    }

    const amountInPaise = chosenAmountPaise;
    const totalCount = autoRenewPlan.totalCount;

    // 9. Atomic single-flight per user & plan
    const flightKey = `sub_create:${user.id}:${planCode}`;
    const resultResponse = await singleFlight(flightKey, async () => {
      // Check for an active non-expired subscription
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
        return NextResponse.json(
          {
            error: "You already have an active subscription.",
            code: "ACTIVE_SUBSCRIPTION_EXISTS",
          },
          { status: 409 }
        );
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
          return NextResponse.json(
            { error: "This plan is not available for your current plan.", code: refusal },
            { status: 409 }
          );
        }
      }

      const fetchCaller = deps.fetchFn || fetch;
      const gateway = { keyId, keySecret, fetchFn: fetchCaller };

      const reuseResponse = async (order: PendingMandateOrder) => {
        if (!(await ensureOrderConsent(supabaseAdmin, user.id, order, consentRecord))) {
          log.error("Failed to record consent on reused pending order", { subscriptionId: order.provider_order_id });
          return NextResponse.json(
            { error: "Failed to record subscription consent. Please try again.", code: "CONSENT_RECORD_FAILED" },
            { status: 500 }
          );
        }
        log.info("Reusing existing pending subscription mandate", { subscriptionId: order.provider_order_id });
        return NextResponse.json({
          subscriptionId: order.provider_order_id,
          keyId,
          planId: razorpayPlanId.trim(),
          planCode,
          status: "created",
          reused: true,
        });
      };

      // One pending mandate per user across plans: same plan reuses it, a different plan gets 409
      const keyMode = resolvedMode as KeyMode; // checked equal to configuredMode (test | live) above
      const decision = await resolvePendingMandates({
        supabaseAdmin,
        userId: user.id,
        planCode,
        mode: keyMode,
        razorpayPlanId: razorpayPlanId.trim(),
        amountPaise: chosenAmountPaise,
        gateway,
      });
      if (decision.kind === "conflict") {
        log.warn("Subscription create refused by pending-mandate check", { code: decision.code });
        return NextResponse.json({ error: decision.error, code: decision.code }, { status: decision.status });
      }
      if (decision.kind === "reuse") {
        return await reuseResponse(decision.order);
      }

      // The offer check above only knows orders paid before the offer was issued. One the offer itself already paid
      // for is found here, before a mandate exists at Razorpay.
      if (appliedOfferId) {
        const open = await findOpenOfferOrder(supabaseAdmin, appliedOfferId, planCode, user.id);
        if (!open.ok) {
          return NextResponse.json({ error: "Offer is temporarily unavailable", code: "OFFER_UNAVAILABLE" }, { status: 503 });
        }
        if (open.exists && open.order?.status === "paid") {
          return NextResponse.json(
            { error: "Your offer was already used. The regular price applies.", code: "OFFER_USED" },
            { status: 409 }
          );
        }
        if (open.exists) {
          return NextResponse.json(
            { error: "An order for this offer is already in progress", code: "OFFER_ORDER_PENDING" },
            { status: 409 }
          );
        }
      }

      // Create Razorpay Subscription via REST API; expire_by bounds how long it can be authorised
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
          // Never on the discounted plan: that plan already charges the wheel's price, so an offer on top takes a
          // first payment lower than the order, and the grant refuses a payment that is not the agreed amount.
          ...(razorpayOfferId && !usingDiscountedPlan ? { offer_id: razorpayOfferId } : {}),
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
        log.error("Failed to create Razorpay subscription", { error: err });
        return NextResponse.json(
          {
            error: err?.error?.description || "Failed to initialize payment gateway subscription",
            code: "RAZORPAY_SUBSCRIPTION_ERROR",
          },
          { status: rzpRes.status || 502 }
        );
      }

      const subscriptionData = await rzpRes.json();

      // The subscription Razorpay returned must charge what the buyer was shown. Compare the plan it names - and the
      // amount, when the entity carries one - against the plan this request chose, before any checkout opens. On a
      // difference, cancel it and refuse: the grant function cannot be this guard, because it only refuses access
      // after the money has been taken.
      const returnedPlanId = typeof subscriptionData?.plan_id === "string" ? subscriptionData.plan_id.trim() : "";
      const returnedAmount = Number(subscriptionData?.amount ?? subscriptionData?.plan_amount);
      const amountDiffers = Number.isFinite(returnedAmount) && Math.round(returnedAmount) !== chosenAmountPaise;
      // An ABSENT plan id is not "another plan". Razorpay's create response names the plan; a response that does not is
      // one this check cannot compare, and refusing on absence turned a valid create into a 502 and preempted the
      // one-pending-mandate refusal a second request must get (409). Absence is logged and the checkout continues; a
      // response that names a DIFFERENT plan is still refused and cancelled below, which is the case this guard is for.
      const planIdDiffers = returnedPlanId !== "" && returnedPlanId !== razorpayPlanId.trim();
      if (returnedPlanId === "") {
        log.warn("Razorpay's create response named no plan id; the wrong-plan check could not run for this subscription", {
          subscriptionId: String(subscriptionData?.id ?? ""),
          requestedPlanId: razorpayPlanId.trim(),
        });
      }
      if (planIdDiffers || amountDiffers) {
        log.error("Razorpay returned a subscription that does not match the requested plan", {
          requestedPlanId: razorpayPlanId.trim(),
          returnedPlanId,
          shownAmountPaise: chosenAmountPaise,
          returnedAmount,
        });
        const cancelled = await cancelRazorpayMandate(String(subscriptionData?.id ?? ""), gateway);
        if (!cancelled) {
          // The mandate could not be cancelled at Razorpay: it is not returned to the client, and the log is the
          // record that someone may have to cancel it by hand before it can ever charge.
          log.error("Failed to cancel a subscription that did not match the requested plan", {
            subscriptionId: String(subscriptionData?.id ?? ""),
          });
        }
        return NextResponse.json(
          {
            error: "We could not start this subscription at the price shown. Nothing was charged; please try again.",
            code: "SUBSCRIPTION_PLAN_MISMATCH",
          },
          { status: 502 }
        );
      }

      // Record pending subscription order in payment_orders with durable consent record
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
          ...(appliedOfferId ? { offer_id: appliedOfferId } : {}),
          metadata: {
            consent: consentRecord,
            expire_by: expireBy,
            // Which Razorpay plan this mandate was created against. A discounted plan and its full-price sibling
            // share a plan code, so this is what tells them apart when a pending checkout is reused.
            razorpay_plan_id: razorpayPlanId.trim(),
          },
        });

      if (orderInsertErr) {
        if (
          orderInsertErr.code === "23505" ||
          orderInsertErr.message?.includes("duplicate") ||
          orderInsertErr.message?.includes("unique")
        ) {
          log.warn("Unique constraint collision on payment_orders; another pending mandate won the race", {
            error: orderInsertErr,
          });
          const recovered = await recoverFromPendingConflict({
            supabaseAdmin,
            userId: user.id,
            planCode,
            mode: keyMode,
            orphanSubscriptionId: subscriptionData.id,
            razorpayPlanId: razorpayPlanId.trim(),
            amountPaise: chosenAmountPaise,
            gateway,
          });
          if (recovered.kind === "reuse") {
            return await reuseResponse(recovered.order);
          }
          const conflict = recovered as Extract<MandateDecision, { kind: "conflict" }>;
          return NextResponse.json({ error: conflict.error, code: conflict.code }, { status: conflict.status });
        }

        log.error("Failed to insert pending subscription into payment_orders", { error: orderInsertErr });
        return NextResponse.json(
          {
            error: "Failed to initialize subscription tracking. Please try again.",
            code: "SUBSCRIPTION_RECORD_FAILED",
          },
          { status: 500 }
        );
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
          log.warn("Failed to update pending subscription metadata on existing subscription row", { error: updateErr });
        }
      }

      return NextResponse.json({
        subscriptionId: subscriptionData.id,
        keyId,
        planId: razorpayPlanId.trim(),
        planCode,
        status: subscriptionData.status,
      });
    });

    return resultResponse.clone();
  } catch (err: any) {
    log.error("Unexpected error in subscription route", { error: err?.message || String(err), stack: err?.stack });
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ error: err?.message || "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  return await handleSubscriptionCancellation(req, deps, cfEnv, log);
}
