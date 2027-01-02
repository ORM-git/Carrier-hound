import { invalidateFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { emptyEnv } from "@/lib/api/envCheck";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getRazorpayKeyMode } from "@/lib/billing/mode";
import { recordFailedEvent } from "@/lib/events/failedEvents";
import { recordWebhookRejection } from "@/lib/billing/webhookRejection";
import { recordProviderPayment } from "@/lib/billing/paymentOrderPaymentId";
import { providerPaidAt, recordProviderPaidAt } from "@/lib/billing/providerPaidAt";
import { reopenExpiredOrderForCapture } from "@/lib/billing/expiredOrderRecovery";
import { retireUnentitledMandate } from "@/lib/billing/retireMandate";
import { readGatewayPeriod } from "@/lib/billing/gatewayPeriod";
import { readPagePayment, settlePagePayment } from "@/lib/billing/paymentPage";
import { createLogger } from "@/lib/observability/logger";
import { verifyWebhookSignatureBytes } from "@/lib/billing/webhookSignature";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { capturePaymentEvent, paymentPersonProperties } from "@/lib/analytics/posthogServer";
import {
  PAYMENT_FAILED_EVENT,
  PAYMENT_INCIDENT_EVENTS,
  PAYMENT_INCIDENT_SOURCE,
  describePaymentIncident,
  paymentIncidentKey,
  safe,
  summarizePaymentIncident,
  webhookEventDetails,
} from "@/lib/billing/paymentIncident";
import { queueFailedRenewalNotice } from "@/lib/billing/failedRenewalNotice";

const baseLog = createLogger({ context: { route: "/api/billing/razorpay/webhook" } });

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

const MAX_BODY_BYTES = 256 * 1024; // 256 KB max payload to protect Edge memory

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, X-Razorpay-Signature, x-razorpay-signature, x-razorpay-event-id, X-Razorpay-Event-Id",
    },
  });
}

/**
 * Reads the request body stream up to maxBytes.
 * Works uniformly for chunked, streamed, or missing Content-Length requests.
 */
async function readBoundedRawBody(
  req: Request,
  maxBytes: number
): Promise<{ rawBytes: Uint8Array; oversize: boolean }> {
  if (!req.body) {
    return { rawBytes: new Uint8Array(0), oversize: false };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          try {
            await reader.cancel();
          } catch (_) {}
          return { rawBytes: new Uint8Array(0), oversize: true };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { rawBytes: result, oversize: false };
}

type WebhookClaim = {
  eventId: string | null;
  supabaseAdmin: any;
  log: any;
};

/**
 * Claims an event id for this delivery.
 *
 * The insert is a single statement on the primary key, so of two deliveries of the same event exactly one
 * comes back with a row and the other comes back with the unique violation 23505, which is the duplicate. The
 * old shape selected first, processed, and wrote the receipt at the end: two concurrent deliveries
 * both read "no receipt" and both ran their side effects, and only the final upsert collapsed.
 *
 * The claimed row is the receipt (processed_at is when the claim was taken), so a delivery that ends
 * in an error releases it again and the provider's retry processes the event.
 */
async function claimWebhookEvent(
  supabaseAdmin: any,
  eventId: string,
  eventType: string,
  payload: any
): Promise<{ state: "claimed" | "duplicate" | "error"; error?: string }> {
  const details = webhookEventDetails(eventType, payload);
  let { data, error } = await supabaseAdmin
    .from("webhook_events")
    .insert({
      event_id: eventId,
      provider: "razorpay",
      event_type: eventType,
      entity_id: details.entity_id,
      order_id: details.order_id,
      payment_id: details.payment_id,
      subscription_id: details.subscription_id,
      amount_paise: details.amount_paise,
      status: details.status,
    })
    .select("event_id");
  // The detail columns come with migration 20261231a. Without them the receipt is written as before, never a 500.
  if (error?.code === "PGRST204" || error?.code === "42703") {
    ({ data, error } = await supabaseAdmin
      .from("webhook_events")
      .insert({ event_id: eventId, provider: "razorpay", event_type: eventType })
      .select("event_id"));
  }

  // insert() has no ignoreDuplicates option: the client dropped it, so every repeat was answered 500 (31 Dec 2026).
  if (error?.code === "23505") return { state: "duplicate" };
  if (error) return { state: "error", error: error.message };
  if (!Array.isArray(data)) return { state: "error", error: "webhook_events claim returned no row set" };
  return { state: data.length > 0 ? "claimed" : "duplicate" };
}

async function releaseWebhookEventClaim(supabaseAdmin: any, eventId: string, log: any): Promise<void> {
  const report = async (message: string) => {
    // A claim that is never released is a webhook that is never retried: the provider's next delivery of this
    // event is answered as a duplicate of a delivery that FAILED, so the grant is lost silently. Logging alone
    // leaves that only in a log line, so it is also recorded where the incident sweeps read failed work.
    log?.error?.(
      "[Razorpay Webhook] Failed to release webhook_events claim; the provider retry will be acknowledged as processed",
      { error: message, eventId }
    );
    try {
      await recordFailedEvent({
        source: "razorpay_webhook_release_failed",
        eventId,
        payload: { eventId },
        error: new Error(`claim release failed: ${message}`),
        supabaseClient: supabaseAdmin,
      });
    } catch (_) {
      // The delivery's own answer is already decided; a recorder that fails must not change it.
    }
  };
  try {
    const { error } = await supabaseAdmin.from("webhook_events").delete().eq("event_id", eventId);
    if (error) await report(error.message || String(error));
  } catch (err: any) {
    await report(err?.message || String(err));
  }
}

export async function POST(req: Request) {
  const claim: WebhookClaim = { eventId: null, supabaseAdmin: null, log: null };
  const res = await handleWebhookRequest(req, claim);

  // A non-2xx answer means this delivery's effects did not land. Release the claim so the provider's
  // retry processes the event instead of being acknowledged as a duplicate of a failed delivery.
  if (claim.eventId && res.status >= 400) {
    await releaseWebhookEventClaim(claim.supabaseAdmin, claim.eventId, claim.log);
  }

  return res;
}

async function handleWebhookRequest(req: Request, claim: WebhookClaim): Promise<NextResponse> {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);

  // 1. Feature Flag Gating
  if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
    return NextResponse.json(
      {
        error: "Billing is currently unavailable",
        code: "BILLING_DISABLED",
      },
      { status: 503 }
    );
  }

  let eventId = "";
  let payload: any = {};
  let supabaseAdmin: any = null;

  try {
    // 2. Gateway and Secret Configuration
    const webhookSecret = getRuntimeEnv("RAZORPAY_WEBHOOK_SECRET", cfEnv);
    if (!webhookSecret) {
      const empty = emptyEnv(["RAZORPAY_WEBHOOK_SECRET"], "Razorpay Webhook", cfEnv);
      if (!empty) log.error("[Razorpay Webhook] Missing RAZORPAY_WEBHOOK_SECRET");
      if (empty) return NextResponse.json(empty, { status: 500 });
      return NextResponse.json(
        { error: "Webhook secret is not configured" },
        { status: 500 }
      );
    }

    // Key precedence: NEXT_PUBLIC_RAZORPAY_KEY_ID || RAZORPAY_KEY_ID
    const serverKeyId =
      getRuntimeEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", cfEnv) ||
      getRuntimeEnv("RAZORPAY_KEY_ID", cfEnv) ||
      "";
    const serverMode = getRazorpayKeyMode(serverKeyId);
    if (serverMode === "unknown") {
      const empty = emptyEnv(["NEXT_PUBLIC_RAZORPAY_KEY_ID"], "Razorpay Webhook", cfEnv);
      if (!empty) log.error("[Razorpay Webhook] Server Razorpay key configuration missing or invalid prefix");
      if (empty) return NextResponse.json(empty, { status: 500 });
      return NextResponse.json(
        {
          error: "Server Razorpay key configuration invalid",
          code: "RAZORPAY_CONFIG_INVALID",
        },
        { status: 500 }
      );
    }
    const serverKeySecret = getRuntimeEnv("RAZORPAY_KEY_SECRET", cfEnv);
    const mandateGateway = serverKeySecret
      ? { keyId: serverKeyId, keySecret: serverKeySecret, fetchFn: deps?.fetchFn }
      : null;

    // 3. Signature Header Extraction
    const signature =
      req.headers.get("x-razorpay-signature") ||
      req.headers.get("X-Razorpay-Signature");

    if (!signature) {
      log.warn("[Razorpay Webhook] Delivery refused: missing signature header");
      await recordWebhookRejection("MISSING_SIGNATURE", req.headers, 0, { supabaseClient: supabaseAdmin, cfEnv });
      return NextResponse.json(
        { error: "Missing signature header", code: "MISSING_SIGNATURE" },
        { status: 400 }
      );
    }

    // 4. Bounded Byte Ingestion (413 on oversize)
    const { rawBytes, oversize } = await readBoundedRawBody(req, MAX_BODY_BYTES);
    if (oversize) {
      log.warn("[Razorpay Webhook] Payload exceeded size limit", { maxBytes: MAX_BODY_BYTES });
      await recordWebhookRejection("PAYLOAD_TOO_LARGE", req.headers, MAX_BODY_BYTES, { supabaseClient: supabaseAdmin, cfEnv });
      return NextResponse.json(
        { error: "Payload too large", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }

    // 5. Signature Verification via WebCrypto verify primitive
    const isValidSignature = await verifyWebhookSignatureBytes(
      rawBytes,
      signature,
      webhookSecret
    );

    if (!isValidSignature) {
      // The one that matters: a rotated secret lands here on every delivery, and before this line it landed nowhere.
      log.error("[Razorpay Webhook] Delivery refused: signature does not match RAZORPAY_WEBHOOK_SECRET");
      await recordWebhookRejection("INVALID_SIGNATURE", req.headers, rawBytes.byteLength, { supabaseClient: supabaseAdmin, cfEnv });
      return NextResponse.json(
        { error: "Invalid webhook signature", code: "INVALID_SIGNATURE" },
        { status: 400 }
      );
    }

    // 6. JSON Parse
    try {
      const text = new TextDecoder().decode(rawBytes);
      payload = JSON.parse(text);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body" },
        { status: 400 }
      );
    }

    // 7. Validate Payload Shape
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return NextResponse.json(
        { error: "Malformed payload shape", code: "MALFORMED_PAYLOAD" },
        { status: 400 }
      );
    }

    const eventType = payload.event;
    if (!eventType || typeof eventType !== "string" || !eventType.trim()) {
      return NextResponse.json(
        { error: "Missing or invalid event field in payload", code: "MALFORMED_PAYLOAD" },
        { status: 400 }
      );
    }

    const isOrderFulfillmentEvent =
      eventType === "order.paid" || eventType === "payment.captured";

    const pageAccountField = (getRuntimeEnv("RAZORPAY_PAGE_ACCOUNT_FIELD", cfEnv) || "").trim();
    const pagePayment = pageAccountField && isOrderFulfillmentEvent ? readPagePayment(payload) : null;

    let orderId = "";
    if (isOrderFulfillmentEvent) {
      orderId =
        payload.payload?.order?.entity?.id ||
        payload.payload?.payment?.entity?.order_id ||
        pagePayment?.paymentId ||
        "";

      if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
        return NextResponse.json(
          { error: "Missing order_id in webhook payload", code: "MISSING_ORDER_ID" },
          { status: 400 }
        );
      }
      orderId = orderId.trim();
    }

    // 8. Event ID Resolution (Validated stable ID)
    const headerEventId =
      req.headers.get("x-razorpay-event-id") ||
      req.headers.get("X-Razorpay-Event-Id");

    const payloadEventId =
      typeof payload.event_id === "string" && payload.event_id.trim()
        ? payload.event_id.trim()
        : typeof payload.id === "string" && payload.id.trim()
          ? payload.id.trim()
          : "";

    if (headerEventId && headerEventId.trim()) {
      eventId = headerEventId.trim();
    } else if (payloadEventId) {
      eventId = payloadEventId;
    } else if (orderId) {
      eventId = `${orderId}:${eventType}`;
    } else if (payload.payload?.payment?.entity?.id) {
      eventId = `${payload.payload.payment.entity.id}:${eventType}`;
    } else if (payload.payload?.subscription?.entity?.id) {
      eventId = `${payload.payload.subscription.entity.id}:${eventType}`;
    } else if (payload.payload?.order?.entity?.id) {
      eventId = `${payload.payload.order.entity.id}:${eventType}`;
    } else if (payload.subscription_id) {
      eventId = `${payload.subscription_id}:${eventType}`;
    }

    if (!eventId) {
      return NextResponse.json(
        { error: "Unable to determine stable event identifier", code: "MALFORMED_PAYLOAD" },
        { status: 400 }
      );
    }

    /* Auto-renew flag scope (24 Dec). NEXT_PUBLIC_AUTORENEW_ENABLED gates whether we CREATE a mandate - the
       subscription route refuses at 503 - and it must never gate whether we honour one. This route used to answer
       200 {ignored: AUTORENEW_DISABLED} for every subscription.* event while the flag was off, which is the worst
       possible answer: Razorpay stops retrying, the customer's card is charged for a cycle, and no access is
       granted. Nothing records that they paid. Turning the flag off after a single mandate exists would silently
       take money from that customer every cycle. So the flag is read here only to log the state; a paid event is
       always processed, and the RPC decides from the subscription row whether the mandate is ours. */
    if (eventType.startsWith("subscription.")) {
      if (getRuntimeEnv("NEXT_PUBLIC_AUTORENEW_ENABLED", cfEnv) !== "true") {
        log.info("[Razorpay Webhook] Auto-renew creation flag is off; still processing an existing mandate's event", {
          eventType,
          eventId,
        });
      }
    }

    // 9. Supabase Admin Initialization
    try {
      if (deps.getSupabaseAdmin) {
        supabaseAdmin = deps.getSupabaseAdmin();
      } else {
        const supabaseUrl =
          getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", cfEnv) ||
          getRuntimeEnv("SUPABASE_URL", cfEnv) ||
          "https://szakevhxhwpeskidvtfs.supabase.co";
        const serviceKey =
          getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
          getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv);

        if (!supabaseUrl || !serviceKey) {
          throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Razorpay Webhook", cfEnv)?.error ?? "Supabase service configuration missing");
        }

        supabaseAdmin = createClient(supabaseUrl, serviceKey, {
          auth: { persistSession: false },
        });
      }
    } catch (err: any) {
      log.error("[Razorpay Webhook] Supabase admin init error", { error: err?.message || String(err) });
      const empty = deps.getSupabaseAdmin ? null : emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "Razorpay Webhook", cfEnv);
      if (empty) return NextResponse.json(empty, { status: 500 });
      return NextResponse.json(
        { error: "Supabase service configuration missing" },
        { status: 500 }
      );
    }

    // -------------------------------------------------------------------------
    // Atomic idempotency claim: one statement, one winner.
    // -------------------------------------------------------------------------
    const claimResult = await claimWebhookEvent(supabaseAdmin, eventId, eventType, payload);

    if (claimResult.state === "error") {
      log.error("[Razorpay Webhook] DB error claiming webhook event", {
        error: claimResult.error,
        eventId,
      });
      return NextResponse.json(
        { error: "Database error claiming webhook event", code: "DATABASE_ERROR" },
        { status: 500 }
      );
    }

    if (claimResult.state === "claimed") {
      claim.eventId = eventId;
      claim.supabaseAdmin = supabaseAdmin;
      claim.log = log;
    }

    if (claimResult.state === "duplicate") {
      // Order fulfillment keeps the recovery it already had: a claim whose order is still unpaid
      // belongs to a delivery that died before the grant landed, so this delivery finishes it. The
      // money path is the source of truth here, and fulfil_payment_order returns already_paid when
      // the grant did land, so this cannot grant twice.
      if (!isOrderFulfillmentEvent) {
        return NextResponse.json(
          {
            received: true,
            alreadyProcessed: true,
            eventId,
            event: eventType,
          },
          { status: 200 }
        );
      }

      const { data: claimedOrder, error: claimedOrderErr } = await supabaseAdmin
        .from("payment_orders")
        .select("status, plan_code")
        .eq("provider_order_id", orderId)
        .maybeSingle();

      if (claimedOrderErr) {
        log.error("[Razorpay Webhook] DB error reading the order behind a duplicate claim", {
          error: claimedOrderErr.message,
          orderId,
          eventId,
        });
        return NextResponse.json(
          { error: "Database error querying order", code: "DATABASE_ERROR" },
          { status: 500 }
        );
      }

      if (claimedOrder?.status === "paid") {
        return NextResponse.json(
          {
            received: true,
            alreadyProcessed: true,
            eventId,
            testMode: serverMode === "test",
            isPro: serverMode === "live" && Boolean(claimedOrder.plan_code),
          },
          { status: 200 }
        );
      }

      log.warn("[Razorpay Webhook] Duplicate claim on an unpaid order; finishing the fulfillment", {
        eventId,
        orderId,
        status: claimedOrder?.status || "missing",
      });
    }

    // -------------------------------------------------------------------------
    // (3 & 4) One atomic paid-cycle path: subscription.activated & subscription.charged
    // Handled in either order, binds subscription_id on first grant,
    // records initial_payment_id, prevents duplicate credit, supports new users.
    // -------------------------------------------------------------------------
    if (eventType === "subscription.activated" || eventType === "subscription.charged") {
      const subId =
        payload.payload?.subscription?.entity?.id ||
        payload.payload?.payment?.entity?.subscription_id ||
        payload.subscription_id ||
        payload.payload?.order?.entity?.id ||
        "";

      if (!subId || typeof subId !== "string" || !subId.trim()) {
        return NextResponse.json(
          { error: "Missing subscription id in webhook payload", code: "MISSING_SUBSCRIPTION_ID" },
          { status: 400 }
        );
      }
      const cleanSubId = subId.trim();

      // (4) Reject events with missing payment_id for any grant
      const paymentId =
        payload.payload?.payment?.entity?.id ||
        payload.payload?.subscription?.entity?.payment_id ||
        payload.payment_id ||
        "";

      if (!paymentId || typeof paymentId !== "string" || !paymentId.trim()) {
        return NextResponse.json(
          { error: "Missing payment_id for subscription grant", code: "MISSING_PAYMENT_ID" },
          { status: 400 }
        );
      }
      const cleanPaymentId = paymentId.trim();

      // Extract amount in paise if available
      const rawAmount =
        payload.payload?.payment?.entity?.amount ??
        payload.payload?.subscription?.entity?.amount ??
        payload.amount;
      const amountPaise = typeof rawAmount === "number" && rawAmount > 0 ? rawAmount : null;

      const rawCurrency =
        payload.payload?.payment?.entity?.currency ??
        payload.payload?.subscription?.entity?.currency ??
        payload.currency ??
        "INR";
      const cleanCurrency = typeof rawCurrency === "string" ? rawCurrency.trim().toUpperCase() : "INR";

      if (serverMode === "live" && cleanCurrency !== "INR") {
        log.error("[Razorpay Webhook] Currency mismatch for subscription grant", {
          currency: cleanCurrency,
          subId: cleanSubId,
        });
        return NextResponse.json(
          { error: `Currency mismatch: only INR is supported, received ${cleanCurrency}`, code: "INVALID_CURRENCY" },
          { status: 400 }
        );
      }

      // Mode isolation, provider, and ban pre-check
      let { data: dbOrder, error: orderLookupErr } = await supabaseAdmin
        .from("payment_orders")
        .select("id, provider, mode, user_id, status, plan_code, amount_paise, metadata")
        .eq("provider_order_id", cleanSubId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (orderLookupErr) {
        log.error("[Razorpay Webhook] DB error querying payment_orders", {
          error: orderLookupErr.message,
          orderId: cleanSubId,
        });
        return NextResponse.json(
          { error: "Database error querying order", code: "DATABASE_ERROR" },
          { status: 500 }
        );
      }

      if (dbOrder) {
        if (dbOrder.provider && dbOrder.provider !== "razorpay") {
          return NextResponse.json(
            { error: "Invalid payment provider", code: "INVALID_PROVIDER" },
            { status: 400 }
          );
        }
        if (dbOrder.mode && dbOrder.mode !== serverMode) {
          log.error("[Razorpay Webhook] Mode mismatch between order and server credentials", {
            orderMode: dbOrder.mode,
            serverMode,
          });
          return NextResponse.json(
            {
              error: `Webhook mode mismatch: cannot process ${dbOrder.mode} order with ${serverMode} credentials`,
              code: "MODE_MISMATCH",
            },
            { status: 400 }
          );
        }
        if (dbOrder.user_id) {
          const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
          const banCheck = await banChecker(supabaseAdmin, dbOrder.user_id);
          if (banCheck?.isBlocked) {
            return NextResponse.json(
              { error: banCheck.error || "Account suspended. Access revoked by administrator.", code: "USER_BLOCKED" },
              { status: 403 }
            );
          }
        }
      } else {
        /* Fail closed on a lookup error (20 Dec). Dropping the error left subRow null, which skipped the provider,
           mode and banned-user refusals below in one go - a DB blip turned three refusals into a grant attempt, with
           the only remaining check inside fulfil_subscription_renewal. Refusing here keeps the route's own guard
           load-bearing instead of decorative. */
        const { data: subRow, error: subLookupErr } = await supabaseAdmin
          .from("subscriptions")
          .select("id, user_id, provider, metadata")
          .eq("subscription_id", cleanSubId)
          .maybeSingle();

        if (subLookupErr) {
          log.error("[Razorpay Webhook] DB error querying subscriptions for grant", {
            error: subLookupErr.message,
            subId: cleanSubId,
          });
          return NextResponse.json(
            { error: "Database error checking subscription before grant", code: "DATABASE_ERROR" },
            { status: 500 }
          );
        }

        if (subRow) {
          if (subRow.provider && subRow.provider !== "razorpay") {
            return NextResponse.json(
              { error: "Invalid payment provider", code: "INVALID_PROVIDER" },
              { status: 400 }
            );
          }
          const subMode = subRow.metadata?.mode || "live";
          if (subMode !== serverMode) {
            return NextResponse.json(
              {
                error: `Webhook mode mismatch: cannot process ${subMode} subscription with ${serverMode} credentials`,
                code: "MODE_MISMATCH",
              },
              { status: 400 }
            );
          }
          if (subRow.user_id) {
            const banChecker = deps.verifyUserNotBanned || verifyUserNotBanned;
            const banCheck = await banChecker(supabaseAdmin, subRow.user_id);
            if (banCheck?.isBlocked) {
              return NextResponse.json(
                { error: banCheck.error || "Account suspended. Access revoked by administrator.", code: "USER_BLOCKED" },
                { status: 403 }
              );
            }
          }
        }
      }

      // Extract durable event timestamp (created_at on top-level payload only, NOT subscription.created_at)
      const eventTimestamp =
        typeof payload.created_at === "number" && payload.created_at > 0
          ? payload.created_at
          : null;

      // The paid period the gateway itself reports for this cycle (see gatewayPeriod.ts).
      const gatewayPeriod = readGatewayPeriod(payload.payload?.subscription?.entity);

      // Execute atomic renewal/activation RPC
      const { data: renewalRes, error: renewalErr } = await supabaseAdmin.rpc(
        "fulfil_subscription_renewal",
        {
          p_razorpay_subscription_id: cleanSubId,
          p_payment_id: cleanPaymentId,
          p_expected_mode: serverMode,
          p_amount_paise: amountPaise,
          p_event_timestamp: eventTimestamp,
        }
      );

      if (renewalErr) {
        log.error("[Razorpay Webhook] fulfil_subscription_renewal RPC error", {
          error: renewalErr.message || String(renewalErr),
          subId: cleanSubId,
          paymentId: cleanPaymentId,
        });
        try {
          await recordFailedEvent({
            source: "razorpay_webhook",
            eventId,
            payload: {
              event: eventType,
              subscription_id: cleanSubId,
              payment_id: cleanPaymentId,
              mode: serverMode,
            },
            error: renewalErr,
            supabaseClient: supabaseAdmin,
          });
        } catch (_) {}

        return NextResponse.json(
          { error: "Subscription renewal failed", code: "RENEWAL_FAILED" },
          { status: 500 }
        );
      }

      if (renewalRes?.ignored) {
        log.info("[Razorpay Webhook] Paid event ignored by RPC", {
          subId: cleanSubId,
          reason: renewalRes.reason,
        });
        // Paid but not the user's bound mandate: stop it charging again and record the payment for refund
        const retired = await retireUnentitledMandate({
          supabaseAdmin,
          subscriptionId: cleanSubId,
          paymentId: cleanPaymentId,
          eventId,
          eventType,
          mode: serverMode,
          reason: renewalRes.reason || "OLD_MANDATE_IGNORED",
          gateway: mandateGateway,
        });
        if (!retired.ok) {
          // Retryable: Razorpay redelivers until the mandate is confirmed cancelled and the refund is recorded
          log.error("[Razorpay Webhook] Could not retire unentitled mandate; asking Razorpay to retry", {
            subId: cleanSubId,
            razorpayCancelled: retired.razorpayCancelled,
            recorded: retired.recorded,
          });
          return NextResponse.json(
            { error: "Could not secure the unentitled mandate; retry", code: "MANDATE_RETIRE_FAILED" },
            { status: 500 }
          );
        }
        const razorpayCancelled = retired.razorpayCancelled;
        return NextResponse.json(
          {
            received: true,
            ignored: true,
            reason: renewalRes.reason || "OLD_MANDATE_IGNORED",
            razorpayCancelled,
            event: eventType,
            eventId,
            details: renewalRes,
          },
          { status: 200 }
        );
      }

      if (!renewalRes || !renewalRes.success) {
        log.error("[Razorpay Webhook] fulfil_subscription_renewal returned failure", {
          code: renewalRes?.code,
          error: renewalRes?.error,
          subId: cleanSubId,
        });
        try {
          await recordFailedEvent({
            source: "razorpay_webhook",
            eventId,
            payload: {
              event: eventType,
              subscription_id: cleanSubId,
              payment_id: cleanPaymentId,
              mode: serverMode,
            },
            error: renewalRes?.error || "fulfil_subscription_renewal returned failure",
            supabaseClient: supabaseAdmin,
          });
        } catch (_) {}

        const statusCode =
          renewalRes?.code === "SUBSCRIPTION_NOT_FOUND"
            ? 404
            : renewalRes?.code === "USER_BANNED"
              ? 403
              : renewalRes?.code === "MODE_MISMATCH" ||
                  renewalRes?.code === "MODE_UNKNOWN" ||
                  renewalRes?.code === "INVALID_EXPECTED_MODE" ||
                  renewalRes?.code === "INVALID_PAYMENT_AMOUNT" ||
                  renewalRes?.code === "INVALID_PROVIDER" ||
                  renewalRes?.code === "MISSING_PAYMENT_ID" ||
                  renewalRes?.code === "PLAN_AMOUNT_MISMATCH" ||
                  renewalRes?.code === "INVALID_PLAN_CODE"
                ? 400
                : 500;

        return NextResponse.json(
          {
            error: renewalRes?.error || "Subscription grant failed",
            code: renewalRes?.code || "FULFILLMENT_FAILED",
          },
          { status: statusCode }
        );
      }

      /* Paid period as the gateway reports it (24 Dec). The RPC above grants the plan's fixed 7/30/90 days; the
         gateway bills calendar months, so a 31-day month ended access a day before the next charge. This extends the
         stored period end to the gateway's own, monotonically - it can lengthen an access window, never shorten one.
         Tolerated missing: the function is owner-applied DDL, so a build that ships before the migration must keep
         granting (the day count is still correct, just tight). Every other failure asks Razorpay to retry. */
      let gatewayPeriodExtended: boolean | null = null;
      if (gatewayPeriod.end) {
        const { data: periodRes, error: periodErr } = await supabaseAdmin.rpc(
          "extend_subscription_to_gateway_period",
          {
            p_razorpay_subscription_id: cleanSubId,
            p_period_start: gatewayPeriod.start,
            p_period_end: gatewayPeriod.end,
            p_expected_mode: serverMode,
          }
        );

        if (periodErr) {
          const functionMissing =
            periodErr.code === "42883" ||
            periodErr.code === "PGRST202" ||
            /could not find the function|does not exist/i.test(periodErr.message || "");
          if (functionMissing) {
            log.warn("[Razorpay Webhook] Gateway-period extension not applied yet; access keeps the plan day count", {
              subId: cleanSubId,
              gatewayPeriodEnd: gatewayPeriod.end,
            });
          } else {
            log.error("[Razorpay Webhook] Could not extend access to the gateway's paid period", {
              error: periodErr.message || String(periodErr),
              subId: cleanSubId,
              gatewayPeriodEnd: gatewayPeriod.end,
            });
            return NextResponse.json(
              { error: "Could not apply the paid period; retry", code: "PERIOD_EXTEND_FAILED" },
              { status: 500 }
            );
          }
        } else {
          gatewayPeriodExtended = Boolean((periodRes as any)?.success);
          if (gatewayPeriodExtended === false) {
            log.warn("[Razorpay Webhook] Gateway-period extension declined", {
              subId: cleanSubId,
              reason: (periodRes as any)?.code || (periodRes as any)?.reason || "unknown",
            });
          }
        }
      }

      /* The payment that settled this mandate goes onto the order row (31 Dec). A subscription order is keyed by the
         mandate id in provider_order_id - that is the schema's design and every lookup depends on it, so Razorpay's
         order id has no column of its own here. What was missing is the payment itself: with provider_payment_id null,
         a reconciliation keyed on it found nothing, and paid_at was our webhook write time instead of the provider's.
         recordProviderPayment only fills a paid row that carries no payment id, so a replay can never replace the
         payment that settled the order; recordProviderPaidAt only ever moves the time earlier, to the provider's own.
         Neither throws: bookkeeping must not turn a captured payment into a retry storm. */
      const mandatePayment = payload.payload?.payment?.entity;
      await recordProviderPayment(supabaseAdmin, {
        providerOrderId: cleanSubId,
        paymentId: cleanPaymentId,
        method: typeof mandatePayment?.method === "string" ? mandatePayment.method : null,
        amountPaise: typeof mandatePayment?.amount === "number" ? mandatePayment.amount : null,
      });
      await recordProviderPaidAt(supabaseAdmin, {
        orderId: dbOrder?.id ?? null,
        paidAt: providerPaidAt(mandatePayment, payload.created_at),
      });

      // The grant has landed, so the feed's cached entitlement must not outlive it (23 Dec). The reader is looked up
      // here rather than carried from the pre-grant check, which sits in a narrower scope. Fire and forget: a cache
      // that cannot be reached costs at most the 45s TTL, never the grant.
      {
        const { data: grantedSub } = await supabaseAdmin
          .from("subscriptions")
          .select("user_id")
          .eq("subscription_id", cleanSubId)
          .maybeSingle();
        if (grantedSub?.user_id) void invalidateFeedPrepool(grantedSub.user_id).catch(() => false);
      }

      // Billing fact, server-side: a subscription cycle the provider has charged. already_processed means this
      // exact payment was granted before (provider retry), so it must not be counted twice.
      if (!(renewalRes as any).already_processed) {
        const renewalPlan = dbOrder?.plan_code || (renewalRes as any)?.plan_code || null;
        const capture = await capturePaymentEvent({
          distinctId: (renewalRes as any)?.user_id || dbOrder?.user_id || null,
          event: "payment_completed",
          plan: renewalPlan,
          kind: eventType === "subscription.activated" ? "subscription" : "renewal",
          mode: serverMode,
          amountPaise: amountPaise ?? dbOrder?.amount_paise ?? null,
          currency: cleanCurrency,
          transactionKey: cleanPaymentId,
          orderId: cleanSubId,
          personProperties: paymentPersonProperties(renewalPlan, new Date()),
          env: await getCloudflareEnv(),
          supabaseClient: supabaseAdmin,
        });
        if (!capture.ok) {
          log.warn("[Razorpay Webhook] renewal payment_completed was not recorded everywhere", {
            paymentId: cleanPaymentId,
            code: capture.code,
            reason: capture.reason,
            failedEventId: capture.failedEventId,
          });
        }
      }

      return NextResponse.json(
        {
          received: true,
          fulfilled: true,
          renewed: true,
          eventId,
          alreadyProcessed: Boolean(renewalRes.already_processed),
          periodExtended: gatewayPeriodExtended,
          testMode: serverMode === "test" || Boolean(renewalRes.test_mode),
          isPro: serverMode === "live" && Boolean(renewalRes.is_pro),
          details: renewalRes,
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------------
    // (5) Subscription Lifecycle Events (halted, cancelled, completed, past_due, pending, paused, resumed)
    // Only mutates if subscription_id is the currently bound mandate.
    // Ignores out-of-order older events.
    // -------------------------------------------------------------------------
    const isLifecycleEvent =
      eventType === "subscription.pending" ||
      eventType === "subscription.halted" ||
      eventType === "subscription.cancelled" ||
      eventType === "subscription.canceled" ||
      eventType === "subscription.completed" ||
      eventType === "subscription.past_due" ||
      eventType === "subscription.paused" ||
      eventType === "subscription.resumed";

    if (isLifecycleEvent) {
      const subId =
        payload.payload?.subscription?.entity?.id ||
        payload.payload?.payment?.entity?.subscription_id ||
        payload.subscription_id ||
        "";

      if (!subId || typeof subId !== "string" || !subId.trim()) {
        return NextResponse.json(
          { error: "Missing subscription id in webhook payload", code: "MISSING_SUBSCRIPTION_ID" },
          { status: 400 }
        );
      }
      const cleanSubId = subId.trim();

      // Extract durable event timestamp (created_at on top-level payload only, NOT subscription.created_at)
      const eventTimestamp =
        typeof payload.created_at === "number" && payload.created_at > 0
          ? payload.created_at
          : null;

      // Atomic transition via handle_subscription_lifecycle_event RPC
      const { data: lifecycleRes, error: lifecycleErr } = await supabaseAdmin.rpc(
        "handle_subscription_lifecycle_event",
        {
          p_razorpay_subscription_id: cleanSubId,
          p_event_type: eventType,
          p_event_timestamp: eventTimestamp,
          p_expected_mode: serverMode,
        }
      );

      if (lifecycleErr) {
        log.error("[Razorpay Webhook] handle_subscription_lifecycle_event RPC error", {
          error: lifecycleErr.message || String(lifecycleErr),
          subId: cleanSubId,
          eventType,
        });
        return NextResponse.json(
          { error: "Failed to update subscription lifecycle", code: "DATABASE_ERROR" },
          { status: 500 }
        );
      }

      if (lifecycleRes?.ignored) {
        log.info("[Razorpay Webhook] Lifecycle event ignored by RPC", {
          subId: cleanSubId,
          eventType,
          reason: lifecycleRes.reason,
        });
        return NextResponse.json(
          {
            received: true,
            ignored: true,
            reason: lifecycleRes.reason || "UNBOUND_MANDATE",
            event: eventType,
            subscriptionId: cleanSubId,
            eventId,
            details: lifecycleRes,
          },
          { status: 200 }
        );
      }

      if (!lifecycleRes || !lifecycleRes.success) {
        log.error("[Razorpay Webhook] handle_subscription_lifecycle_event returned failure", {
          code: lifecycleRes?.code,
          error: lifecycleRes?.error,
          subId: cleanSubId,
        });
        const statusCode =
          lifecycleRes?.code === "USER_BANNED"
            ? 403
            : lifecycleRes?.code === "MODE_MISMATCH" ||
                lifecycleRes?.code === "MODE_UNKNOWN" ||
                lifecycleRes?.code === "INVALID_EXPECTED_MODE" ||
                lifecycleRes?.code === "INVALID_PROVIDER" ||
                lifecycleRes?.code === "INVALID_EVENT_TYPE" ||
                lifecycleRes?.code === "INVALID_SUBSCRIPTION_ID"
              ? 400
              : 500;

        return NextResponse.json(
          {
            error: lifecycleRes?.error || "Subscription lifecycle update failed",
            code: lifecycleRes?.code || "LIFECYCLE_UPDATE_FAILED",
          },
          { status: statusCode }
        );
      }

      // The grant has landed, so the feed's cached entitlement must not outlive it (23 Dec). The reader is looked up
      // here rather than carried from the pre-grant check, which sits in a narrower scope. Fire and forget: a cache
      // that cannot be reached costs at most the 45s TTL, never the grant.
      {
        const { data: grantedSub } = await supabaseAdmin
          .from("subscriptions")
          .select("user_id")
          .eq("subscription_id", cleanSubId)
          .maybeSingle();
        if (grantedSub?.user_id) void invalidateFeedPrepool(grantedSub.user_id).catch(() => false);
      }

      return NextResponse.json(
        {
          received: true,
          applied: true,
          testMode: serverMode === "test" || Boolean(lifecycleRes.test_mode),
          event: eventType,
          subscriptionId: cleanSubId,
          eventId,
          status: lifecycleRes.status,
          cancel_at_period_end: lifecycleRes.cancel_at_period_end,
          grace_period_end: lifecycleRes.grace_period_end,
          details: lifecycleRes,
        },
        { status: 200 }
      );
    }

    // Razorpay Payment Page: a captured payment with no order row of ours (paymentPage.ts)
    if (pagePayment) {
      const settled = await settlePagePayment({
        page: pagePayment,
        accountField: pageAccountField,
        mode: serverMode,
        eventType,
        eventId,
        supabaseAdmin,
        log,
        env: cfEnv,
      });
      if (settled) return NextResponse.json(settled.body, { status: settled.status });
    }

    // -------------------------------------------------------------------------
    // One-Time Order Fulfillment Events: order.paid, payment.captured
    // -------------------------------------------------------------------------
    if (isOrderFulfillmentEvent) {
      /* A subscription charge also arrives as payment.captured / order.paid, carrying an order id we never created -
         subscription.activated and subscription.charged are what grant it. Answering 404 here made Razorpay treat the
         delivery as failed: it retries for 24 hours and then disables the webhook, which would stop access for
         one-time buyers and renewals alike (30 Dec 2026). Nothing is granted here; the subscription events do that. */
      const subscriptionIdForEvent =
        payload.payload?.payment?.entity?.subscription_id ||
        payload.payload?.order?.entity?.subscription_id ||
        payload.subscription_id ||
        "";
      if (typeof subscriptionIdForEvent === "string" && subscriptionIdForEvent.trim()) {
        log.warn("[Razorpay Webhook] subscription charge arrived as an order event; subscription.* owns the grant", {
          event: eventType,
          subscriptionId: subscriptionIdForEvent.trim(),
        });
        return NextResponse.json(
          {
            received: true,
            ignored: true,
            reason: "HANDLED_BY_SUBSCRIPTION_EVENT",
            subscriptionId: subscriptionIdForEvent.trim(),
          },
          { status: 200 }
        );
      }

      let orderId =
        payload.payload?.order?.entity?.id ||
        payload.payload?.payment?.entity?.order_id ||
        "";

      if (!orderId || typeof orderId !== "string" || !orderId.trim()) {
        return NextResponse.json(
          { error: "Missing order_id in webhook payload", code: "MISSING_ORDER_ID" },
          { status: 400 }
        );
      }
      orderId = orderId.trim();

      // Query payment_orders authoritatively
      const { data: dbOrder, error: orderLookupErr } = await supabaseAdmin
        .from("payment_orders")
        .select("id, provider, mode, user_id, status, plan_code, addon_code")
        .eq("provider_order_id", orderId)
        .maybeSingle();

      if (orderLookupErr) {
        log.error("[Razorpay Webhook] DB error querying payment_orders", {
          error: orderLookupErr.message,
          orderId,
        });
        try {
          await recordFailedEvent({
            source: "razorpay_webhook",
            eventId,
            payload: { order_id: orderId, event: eventType, error: orderLookupErr.message },
            error: orderLookupErr,
            supabaseClient: supabaseAdmin,
          });
        } catch (_) {}
        return NextResponse.json(
          { error: "Database error querying order", code: "DATABASE_ERROR" },
          { status: 500 }
        );
      }

      if (!dbOrder) {
        return NextResponse.json(
          { error: "Order record not found", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }

      // Require authoritative provider
      if (!dbOrder.provider || dbOrder.provider !== "razorpay") {
        return NextResponse.json(
          { error: "Invalid payment provider", code: "INVALID_PROVIDER" },
          { status: 400 }
        );
      }

      // Require authoritative mode matching server mode
      const orderMode = dbOrder.mode;
      if (!orderMode || orderMode !== serverMode) {
        log.error("[Razorpay Webhook] Mode mismatch between order and server credentials", {
          orderMode,
          serverMode,
        });
        return NextResponse.json(
          {
            error: `Webhook mode mismatch: cannot process ${orderMode || "unknown"} order with ${serverMode} credentials`,
            code: "MODE_MISMATCH",
          },
          { status: 400 }
        );
      }

      // Derive authoritative user from row
      const userId = dbOrder.user_id;
      if (!userId) {
        return NextResponse.json(
          { error: "Order record has no associated user", code: "ORDER_NOT_FOUND" },
          { status: 404 }
        );
      }

      // Reject mismatch between authoritative user and payload notes
      const payloadNotesUserId =
        payload.payload?.payment?.entity?.notes?.user_id ||
        payload.payload?.order?.entity?.notes?.user_id ||
        payload.notes?.user_id ||
        payload.notes?.userId;

      if (payloadNotesUserId && String(payloadNotesUserId).trim() !== String(userId).trim()) {
        log.error("[Razorpay Webhook] User mismatch between payload notes and order row", {
          payloadUserId: payloadNotesUserId,
          orderUserId: userId,
        });
        return NextResponse.json(
          { error: "Payload user does not match order record", code: "USER_MISMATCH" },
          { status: 400 }
        );
      }

      // A capture on an order the abandoned-order sweep retired must still grant: the reader paid, and
      // fulfil_payment_order refuses anything outside ('created','paid'). The capture is proven by the event itself
      // (order.paid / payment.captured) plus the payment entity's amount and currency matching the row.
      if (dbOrder.status === "expired") {
        const capturedEntity = payload.payload?.payment?.entity;
        const reopen = await reopenExpiredOrderForCapture(supabaseAdmin, {
          orderId: dbOrder.id,
          providerOrderId: orderId,
          userId,
          capturedAmountPaise: typeof capturedEntity?.amount === "number" ? capturedEntity.amount : NaN,
          capturedCurrency:
            typeof capturedEntity?.currency === "string" ? capturedEntity.currency.trim().toUpperCase() : "",
        });
        if (!reopen.reopened) {
          if (reopen.reason === "ALREADY_GRANTED") {
            return NextResponse.json(
              {
                received: true,
                alreadyPaid: true,
                eventId,
                testMode: serverMode === "test",
                isPro: serverMode === "live" && Boolean(dbOrder.plan_code),
              },
              { status: 200 }
            );
          }
          log.error("[Razorpay Webhook] Captured payment on an expired order could not be reopened", {
            orderId,
            reason: reopen.reason,
          });
          try {
            await recordFailedEvent({
              source: "razorpay_webhook",
              eventId,
              payload: {
                event: eventType,
                order_id: orderId,
                user_id: userId,
                mode: serverMode,
                reason: reopen.reason,
              },
              error: new Error(`expired order reopen refused: ${reopen.reason}`),
              supabaseClient: supabaseAdmin,
            });
          } catch (_) {}
          // Non-2xx on purpose: the provider retries, so the capture is not lost while a human looks.
          return NextResponse.json(
            { error: "Payment needs a manual check", code: "EXPIRED_ORDER_RECOVERY_REQUIRED" },
            { status: 409 }
          );
        }
      }

      // Call database atomic procedure
      const { data: fulfilRes, error: fulfilErr } = await supabaseAdmin.rpc("fulfil_payment_order", {
        p_provider_order_id: orderId,
        p_user_id: userId,
        p_expected_mode: serverMode,
      });

      if (fulfilErr) {
        log.error("[Razorpay Webhook] fulfil_payment_order RPC error", {
          error: fulfilErr.message || String(fulfilErr),
        });
        try {
          await recordFailedEvent({
            source: "razorpay_webhook",
            eventId,
            payload: {
              event: eventType,
              order_id: orderId,
              user_id: userId,
              mode: serverMode,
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

      // The payment reference lands here, after the RPC error check and before the success check, so it also runs when
      // the RPC reports success = false: the already_paid and ORDER_INVALID_STATE replays, where the row is paid and
      // the id is still missing. What protects it is not this position but the guard inside recordProviderPayment,
      // which only writes onto a row that is status = 'paid' with no payment id yet, and never throws. Moving this
      // call is safe for an unpaid row only because of that guard, so do not replace it with an unguarded write.
      const paymentEntity = payload.payload?.payment?.entity;
      await recordProviderPayment(supabaseAdmin, {
        providerOrderId: orderId,
        paymentId: paymentEntity?.id,
        method: paymentEntity?.method,
        amountPaise: paymentEntity?.amount,
      });

      if (!fulfilRes || !fulfilRes.success) {
        const isGenuinelyPaid =
          fulfilRes?.already_paid === true ||
          (fulfilRes?.code === "ORDER_INVALID_STATE" && dbOrder.status === "paid");

        if (isGenuinelyPaid) {
          return NextResponse.json(
            {
              received: true,
              alreadyPaid: true,
              eventId,
              testMode: serverMode === "test",
              isPro: serverMode === "live" && Boolean(dbOrder.plan_code),
              details: fulfilRes,
            },
            { status: 200 }
          );
        }

        log.error("[Razorpay Webhook] fulfil_payment_order returned failure", {
          code: fulfilRes?.code,
          error: fulfilRes?.error,
        });
        try {
          await recordFailedEvent({
            source: "razorpay_webhook",
            eventId,
            payload: {
              event: eventType,
              order_id: orderId,
              user_id: userId,
              mode: serverMode,
            },
            error: fulfilRes?.error || "fulfil_payment_order returned failure",
            supabaseClient: supabaseAdmin,
          });
        } catch (_) {}

        const statusCode = fulfilRes?.code === "ORDER_NOT_FOUND" ? 404 : 500;
        return NextResponse.json(
          {
            error: fulfilRes?.error || "Payment fulfillment failed",
            code: fulfilRes?.code || "FULFILLMENT_FAILED",
          },
          { status: statusCode }
        );
      }

      // Billing fact, server-side: the provider confirmed this order and this delivery flipped it to paid. The
      // already_paid / ORDER_INVALID_STATE paths above return before this, so a webhook retry (or the client
      // verify arriving first) cannot report the same order twice.
      if (!(fulfilRes as any).already_paid) {
        const payEntity = payload.payload?.payment?.entity;
        const paidPlan = (dbOrder as any).addon_code || dbOrder.plan_code || null;
        const capture = await capturePaymentEvent({
          distinctId: userId,
          event: "payment_completed",
          plan: paidPlan,
          kind: (dbOrder as any).addon_code ? "addon" : "plan",
          mode: serverMode,
          amountPaise: typeof payEntity?.amount === "number" ? payEntity.amount : (dbOrder as any).amount_paise ?? null,
          currency: typeof payEntity?.currency === "string" ? payEntity.currency : null,
          transactionKey: orderId,
          personProperties: paymentPersonProperties(paidPlan, new Date()),
          env: await getCloudflareEnv(),
          supabaseClient: supabaseAdmin,
        });
        // A lost billing fact is recoverable through failed_events, never silently dropped.
        if (!capture.ok) {
          log.warn("[Razorpay Webhook] payment_completed was not recorded everywhere", {
            orderId,
            code: capture.code,
            reason: capture.reason,
            failedEventId: capture.failedEventId,
          });
        }
      }

      return NextResponse.json(
        {
          received: true,
          fulfilled: true,
          eventId,
          testMode: serverMode === "test",
          isPro: serverMode === "live" && Boolean(dbOrder.plan_code),
        },
        { status: 200 }
      );
    }

    // -------------------------------------------------------------------------
    // Provider incident flags (refund.*, payment.dispute.*, payment.failed): record-only owner review.
    // Record-only for provider incidents: this is the only handler now, so the rule lives here alone.
    // way. Reads payment_orders only to match; never changes orders, access, subscriptions, credits, refunds or
    // provider state. The dedupe receipt is written only AFTER the incident is recorded, so a recording failure
    // returns 500 and Razorpay retries.
    // -------------------------------------------------------------------------
    if (PAYMENT_INCIDENT_EVENTS.has(eventType)) {
      const fail = (status: number, code: string, error: string) =>
        NextResponse.json({ error, code }, { status });
      const summary = summarizePaymentIncident(eventType, payload, headerEventId || eventId);
      if (!summary) return fail(400, "MALFORMED_PAYLOAD", "Malformed payload for payment incident event");

      try {
        let paymentOrderId: string | null = null;
        let incidentUserId: string | null = null;
        if (summary.provider_order_id) {
          const { data: row, error: rowErr } = await supabaseAdmin
            .from("payment_orders")
            .select("id, provider, mode, provider_order_id, user_id")
            .eq("provider_order_id", summary.provider_order_id)
            .maybeSingle();
          if (rowErr) return fail(500, "INCIDENT_LOOKUP_FAILED", "Payment incident could not be recorded");
          if (row) {
            if (row.provider && row.provider !== "razorpay") {
              return fail(400, "INVALID_PROVIDER", "Invalid payment provider");
            }
            const rowMode = row.mode || (row.provider_order_id?.startsWith("order_test_") ? "test" : "live");
            if (rowMode !== serverMode) {
              log.error(`[Razorpay Webhook] Mode mismatch on ${eventType}: order mode ${rowMode} vs server mode ${serverMode}`);
              return fail(400, "MODE_MISMATCH", "Webhook mode does not match the order mode");
            }
            paymentOrderId = row.id ?? null;
            incidentUserId = row.user_id ?? null;
          }
        }

        // No separate dedupe read here: the atomic claim at the top of the handler is the idempotency
        // record for every event, and a duplicate delivery of this one was answered there.

        const incident = { ...summary, mode: serverMode, payment_order_id: paymentOrderId };
        const recorded = await recordFailedEvent({
          source: PAYMENT_INCIDENT_SOURCE,
          eventId: paymentIncidentKey(summary),
          payload: incident,
          error: describePaymentIncident(incident),
          supabaseClient: supabaseAdmin,
        });
        if (!recorded?.ok) {
          log.error(`[Razorpay Webhook] Payment incident not recorded for ${eventType}; no dedupe receipt written`);
          return fail(500, "INCIDENT_RECORD_FAILED", "Payment incident could not be recorded");
        }

        // Billing fact, server-side: the provider says this attempt failed. Only payment.failed becomes an
        // analytics event - refunds and disputes are not payment attempts and stay record-only. The person is
        // known only when the failed attempt matches an order row we created.
        if (summary.event === PAYMENT_FAILED_EVENT && incidentUserId) {
          await capturePaymentEvent({
            distinctId: incidentUserId,
            event: "payment_failed",
            plan: null,
            mode: serverMode,
            amountPaise: summary.amount,
            currency: summary.currency,
            transactionKey: summary.provider_payment_id || summary.provider_order_id,
            reason: summary.reason_code || summary.status || "payment_failed",
            env: await getCloudflareEnv(),
          });
        }

        // A declined renewal is the one incident that owes the reader a notice. Grace itself starts on
        // subscription.pending (handle_subscription_lifecycle_event sets in_grace_period + 7 days); what nothing did
        // was tell the reader their card was declined, so access ran out with no warning. Scoped to payment.failed,
        // and only when the failed attempt names a subscription - an order checkout failure has no mandate behind it,
        // and refunds and disputes are not payment attempts. A notice failure must never fail this webhook: the
        // incident is already recorded above, and a 500 would make Razorpay redeliver the whole event.
        if (summary.event === PAYMENT_FAILED_EVENT) {
          const attempt = webhookEventDetails(eventType, payload);
          if (attempt.subscription_id) {
            try {
              const notice = await queueFailedRenewalNotice({
                supabase: supabaseAdmin,
                subscriptionId: attempt.subscription_id,
                providerPaymentId: summary.provider_payment_id,
                failureReason: summary.reason_code,
              });
              log.info("[Razorpay Webhook] Failed-renewal notice", { ...notice, subId: attempt.subscription_id });
            } catch (noticeErr: any) {
              log.error("[Razorpay Webhook] Failed-renewal notice could not be queued", {
                subId: attempt.subscription_id,
                error: noticeErr?.message || String(noticeErr),
              });
            }
          }
        }

        log.info(`[Razorpay Webhook] Recorded payment incident ${eventType}`, { eventType, eventId });
        return NextResponse.json(
          { received: true, recorded: true, recordOnly: true, event: eventType, eventId },
          { status: 200 }
        );
      } catch {
        log.error(`[Razorpay Webhook] Payment incident handling failed for ${eventType}`);
        return fail(500, "INCIDENT_RECORD_FAILED", "Payment incident could not be recorded");
      }
    }

    // -------------------------------------------------------------------------
    // Other non-fulfillment events: acknowledged and ignored.
    // -------------------------------------------------------------------------
    // The claim taken at the top of this handler is the receipt for an event it does not act on.

    log.info(`[Razorpay Webhook] Recorded and ignored event type ${eventType}`, { eventType, eventId });
    return NextResponse.json(
      {
        received: true,
        ignored: true,
        event: eventType,
        eventId,
      },
      { status: 200 }
    );
  } catch (err: any) {
    log.error("[Razorpay Webhook] Unexpected webhook handler error", {
      error: err?.message || String(err),
    });
    if (eventId && supabaseAdmin) {
      try {
        await recordFailedEvent({
          source: "razorpay_webhook",
          eventId,
          // The replay needs the event, the order and the reader. The rest of the body stays out of the table.
          payload: {
            event: payload?.event,
            ...webhookEventDetails(String(payload?.event), payload),
            user_id: safe(payload?.payload?.payment?.entity?.notes?.user_id),
          },
          error: err,
          supabaseClient: supabaseAdmin,
        });
      } catch (_) {}
    }
    return NextResponse.json(
      { error: err?.message || "Internal server error" },
      { status: 500 }
    );
  }
}
