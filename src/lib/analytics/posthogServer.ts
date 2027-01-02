/**
 * Server-side PostHog capture for billing facts: payment_completed / payment_failed.
 *
 * Why this exists
 * ---------------
 * The client facade (src/lib/analytics/posthog.ts) only fires from a browser that is still open when the
 * checkout finishes. A payment is confirmed by the provider, not by the tab: the webhook confirms orders
 * the client never came back for, a user who closes the page right after paying never reports it, and the
 * client event never fires at all for a subscription's first charge, which only the webhook sees. Those are
 * exactly the payments that matter, so the count has to come from the code path that holds the confirmed
 * transaction. This module is that capture path and nothing else.
 *
 * Consent
 * -------
 * The repo's analytics gate is readCookieConsent(), which reads a localStorage record (cm_cookie_notice).
 * localStorage is not sent to a server, so a server-side gate on that record cannot be enforced - not in an
 * edge route, and certainly not in a webhook that has no browser attached. Rather than pretend to honour a
 * consent record we cannot read, these two events are treated as what they are: billing facts about a
 * transaction the provider has already confirmed. They carry the person's Supabase user id, the plan code,
 * the order amount and currency, and nothing else - no email, name, card data, page or device context, no
 * free text. They are also only ever sent for live-mode payments (test-mode orders return early below), so
 * a test checkout can never be counted as revenue. Everything marketing-shaped stays where it was, behind
 * the client consent gate.
 *
 * Contract
 * --------
 * Best effort and never blocking: one short-timeout POST, the caller's response is unchanged whatever happens.
 * Exactly once per order comes from the caller (the fulfilment RPC's already_paid / already_processed paths
 * return before calling this) with `$insert_id` as a second line of defence against a provider retry landing
 * twice.
 *
 * A capture that does not reach PostHog is a payment that happened and left no record, so it is not swallowed
 * silently any more: the attempt returns the reason, and the failure is written through the failed_events
 * dead-letter path (source `posthog_capture`) where the same replay machinery that recovers webhooks retries
 * it. Nothing is retried inline here - the webhook has its own budget and a slow PostHog must never delay a
 * fulfilment.
 *
 * Our own funnel (1 Jan 2027)
 * ---------------------------
 * A completed payment is also written to funnel_events, here, with the same order id and user id, so that the two can be
 * matched payment by payment. A write that fails is recorded and replayed in the same way, and only the half that failed
 * is sent again.
 */

export type PaymentEventName = "payment_completed" | "payment_failed";

/** What the payment was for. `renewal` is a subscription cycle after the first one. */
export type PaymentKind = "plan" | "addon" | "subscription" | "renewal";

export type RazorpayMode = "live" | "test";

export interface PaymentEventInput {
  /** Supabase user id. Never an email, name or any other identifier. */
  distinctId: string | null | undefined;
  event: PaymentEventName;
  /** plan_code or addon_code as recorded on the order; null when the row carries neither. */
  plan: string | null | undefined;
  /** What was paid for. Unknown on a failed attempt that never reached an order row. */
  kind?: PaymentKind;
  /** Provider mode of the order. Only "live" is sent. */
  mode: RazorpayMode;
  amountPaise: number | null | undefined;
  currency: string | null | undefined;
  /** Stable key for this transaction (order id or payment id) - becomes the dedupe `$insert_id`. */
  transactionKey: string | null | undefined;
  /**
   * `payment_orders.provider_order_id`. Left out where transactionKey is already that id. An auto-renew cycle names both:
   * its order id is the mandate (`sub_...`), which every cycle shares, so its key is the payment id.
   */
  orderId?: string | null;
  /** payment_failed only: a short machine code, never provider free text. */
  reason?: string | null;
  /** payment_failed only: the stable code a query groups by (e.g. ORDER_RAZORPAY_CONFIG_ERROR, NO_KEY). */
  code?: string | null;
  /** Person properties to set on payment_completed ($set). Ignored for payment_failed. */
  personProperties?: Record<string, unknown> | null;
  /** Cloudflare request env bindings, when the caller has them. */
  env?: Record<string, any> | null;
  /** Test seam. */
  fetchFn?: typeof fetch;
  now?: () => Date;
  /** Service-role Supabase client, so a failed capture can be recorded for replay. */
  supabaseClient?: any;
  /**
   * Set false while replaying a recorded failure: the replay loop owns the row's attempt bookkeeping, so a
   * retry must never write a second row (or bump the first one) for the same payment.
   */
  recordFailure?: boolean;
  /** Replay only: the one place the event is still missing from. Left out, both get it. */
  only?: PaymentEventSink;
}

/** Where a completed payment is recorded. */
export type PaymentEventSink = "posthog" | "funnel";

export type PaymentCaptureFailureCode =
  | "no_distinct_id"
  | "test_mode"
  | "no_project_key"
  | "no_fetch"
  | "timeout"
  | "network_error"
  | "http_error"
  | "funnel_write";

/** Outcome of one capture attempt. `reason` is one line, safe for logs and for a failed_events row. */
export interface PaymentCaptureResult {
  ok: boolean;
  code?: PaymentCaptureFailureCode;
  reason?: string;
  status?: number;
  /** failed_events row id when the failure was recorded for the replay path. */
  failedEventId?: string;
}

/** failed_events source for a billing event PostHog never accepted. Replayed by replayFailedEvents. */
export const POSTHOG_CAPTURE_SOURCE = "posthog_capture";

const CAPTURE_TIMEOUT_MS = 3000;
const DEFAULT_HOST = "https://us.i.posthog.com";

function envValue(name: string, env?: Record<string, any> | null): string {
  try {
    const fromBindings = env && typeof env === "object" ? env[name] : undefined;
    if (typeof fromBindings === "string" && fromBindings.trim()) return fromBindings.trim();
  } catch {
    // ignore - fall through to process.env
  }
  try {
    const fromProcess = typeof process !== "undefined" ? (process.env as Record<string, string | undefined>)[name] : undefined;
    if (typeof fromProcess === "string" && fromProcess.trim()) return fromProcess.trim();
  } catch {
    // no process in this runtime
  }
  return "";
}

/** Project ingest config, or null when the project key is not configured (capture becomes a no-op). */
export function resolvePostHogConfig(env?: Record<string, any> | null): { key: string; host: string } | null {
  const key = envValue("NEXT_PUBLIC_POSTHOG_KEY", env);
  if (!key) return null;
  const host = (envValue("NEXT_PUBLIC_POSTHOG_HOST", env) || DEFAULT_HOST).replace(/\/+$/, "");
  return { key, host };
}

/** Person properties set on a completed payment. is_paid/plan/paid_at are what the dashboard filters on. */
export function paymentPersonProperties(
  plan: string | null | undefined,
  paidAt: Date,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    is_paid: true,
    plan: plan || "unknown",
    paid_at: paidAt.toISOString(),
    ...(extra || {}),
  };
}

/** The ids that match a payment between PostHog, funnel_events and payment_orders. */
function paymentIds(input: PaymentEventInput): { order_id?: string; payment_id?: string } {
  const key = input.transactionKey || undefined;
  const order = input.orderId || key;
  return { ...(order ? { order_id: order } : {}), ...(key && key !== order ? { payment_id: key } : {}) };
}

/** Pure payload builder - the whole event shape, so the tests can pin it without a network call. */
export function buildPaymentEventPayload(input: PaymentEventInput, apiKey: string): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    provider: "razorpay",
    plan: input.plan || "unknown",
    payment_kind: input.kind || "unknown",
    environment: input.mode,
    $insert_id: `${input.event}:${input.transactionKey || "unknown"}`,
  };
  if (typeof input.amountPaise === "number" && Number.isFinite(input.amountPaise)) {
    properties.amount = Math.round(input.amountPaise) / 100;
  }
  if (input.currency) properties.currency = String(input.currency).trim().toUpperCase();
  if (input.event === "payment_failed" && input.reason) properties.reason = input.reason;
  if (input.event === "payment_failed" && input.code) properties.code = input.code;
  if (input.event === "payment_completed") Object.assign(properties, paymentIds(input));
  if (input.event === "payment_completed" && input.personProperties) {
    properties.$set = input.personProperties;
  }
  return {
    api_key: apiKey,
    event: input.event,
    distinct_id: input.distinctId,
    properties,
  };
}

/** Everything a replay needs to rebuild the exact event that was lost. */
export function buildCaptureFailurePayload(
  input: PaymentEventInput,
  failure: PaymentCaptureResult,
  missing: PaymentEventSink[] = ["posthog"],
): Record<string, unknown> {
  return {
    event: input.event,
    distinct_id: input.distinctId || null,
    plan: input.plan || null,
    kind: input.kind || null,
    mode: input.mode,
    amount_paise: typeof input.amountPaise === "number" && Number.isFinite(input.amountPaise) ? input.amountPaise : null,
    currency: input.currency || null,
    transaction_key: input.transactionKey || null,
    order_id: input.orderId || null,
    missing,
    reason: input.reason || null,
    person_properties: input.personProperties || null,
    error_code: failure.code || null,
    error_detail: failure.reason || null,
  };
}

/** One POST. Never throws: every outcome comes back as a result the caller can log. */
async function sendPaymentEvent(input: PaymentEventInput): Promise<PaymentCaptureResult> {
  if (!input.distinctId) {
    return { ok: false, code: "no_distinct_id", reason: "the order carries no Supabase user id" };
  }
  // A test-mode order is a checkout rehearsal, not a payment: never counted, never a person property.
  if (input.mode !== "live") {
    return { ok: false, code: "test_mode", reason: "test-mode order, not a live payment" };
  }
  const config = resolvePostHogConfig(input.env);
  if (!config) {
    return { ok: false, code: "no_project_key", reason: "NEXT_PUBLIC_POSTHOG_KEY is not configured" };
  }
  const fetchFn = input.fetchFn || (typeof fetch === "function" ? fetch : null);
  if (!fetchFn) {
    return { ok: false, code: "no_fetch", reason: "no fetch implementation in this runtime" };
  }

  const body = JSON.stringify(buildPaymentEventPayload(input, config.key));
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  };
  try {
    if (typeof AbortSignal !== "undefined" && typeof (AbortSignal as any).timeout === "function") {
      init.signal = (AbortSignal as any).timeout(CAPTURE_TIMEOUT_MS);
    }
  } catch {
    // no timeout support in this runtime; the request still goes out
  }

  try {
    const res = await fetchFn(`${config.host}/capture/`, init);
    if (res && (res as Response).ok) return { ok: true };
    const status = res ? (res as Response).status : undefined;
    return {
      ok: false,
      code: "http_error",
      status,
      reason: `PostHog rejected the capture with HTTP ${status ?? "unknown"}`,
    };
  } catch (err: any) {
    const name = String(err?.name || "");
    if (name === "TimeoutError" || name === "AbortError") {
      return { ok: false, code: "timeout", reason: `PostHog did not answer within ${CAPTURE_TIMEOUT_MS}ms` };
    }
    return {
      ok: false,
      code: "network_error",
      reason: err?.message ? String(err.message) : "network error reaching PostHog",
    };
  }
}

/**
 * The same payment in our own funnel. Never throws. A row that is already there is a payment already recorded: the
 * unique index (20270102e) refuses the second one.
 */
async function storeFunnelPayment(input: PaymentEventInput): Promise<PaymentCaptureResult> {
  const failed = (reason: string): PaymentCaptureResult => ({ ok: false, code: "funnel_write", reason: `funnel_events: ${reason}` });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const write = Promise.resolve(
      input.supabaseClient.from("funnel_events").insert({
        event: input.event,
        user_id: input.distinctId,
        metadata: {
          ...paymentIds(input),
          plan: input.plan || "unknown",
          payment_kind: input.kind || "unknown",
          amount_paise: input.amountPaise ?? null,
          currency: input.currency ? String(input.currency).trim().toUpperCase() : null,
        },
      }),
    );
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), CAPTURE_TIMEOUT_MS);
    });
    const res: any = await Promise.race([write, late]);
    if (res === "late") return failed(`no answer within ${CAPTURE_TIMEOUT_MS}ms`);
    if (!res?.error || res.error.code === "23505") return { ok: true };
    return failed(`${res.error.code || "error"} ${res.error.message || ""}`.trim());
  } catch (err: any) {
    return failed(err?.message ? String(err.message) : "the write failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Record a lost billing fact through the failed_events dead-letter path so replayFailedEvents can recover it.
 * The import is ./events/deadLetter and not ./events/failedEvents (2 Jan 2027): failedEvents is the module that reaches
 * the gmail replay path and, through it, the resume parser's Node-only dependency - an Edge Runtime build error on every
 * route this module is reachable from. The insert is a leaf with no replay code in it, so this module stays edge-safe.
 * Loaded dynamically still, so a chunk that fails to load cannot break the payment response.
 */
async function recordCaptureFailure(
  input: PaymentEventInput,
  failure: PaymentCaptureResult,
  missing: PaymentEventSink[],
): Promise<string | undefined> {
  try {
    const { recordFailedEvent } = await import("@/lib/events/deadLetter");
    const res = await recordFailedEvent({
      source: POSTHOG_CAPTURE_SOURCE,
      eventId: `${input.event}:${input.transactionKey || "unknown"}`,
      payload: buildCaptureFailurePayload(input, failure, missing),
      error: `${failure.code || "capture_failed"}: ${failure.reason || "PostHog did not accept the event"}`,
      supabaseClient: input.supabaseClient,
      cfEnv: input.env ?? undefined,
    });
    return res?.ok ? res.id : undefined;
  } catch {
    // Recording the failure must never break the payment response either.
    return undefined;
  }
}

/**
 * Send one billing event, and write a completed payment to our own funnel as well. Returns `ok: true` only when PostHog
 * accepted it and, for a completed payment, funnel_events has it. Every other outcome (no user id,
 * test mode, no key, network error, timeout, non-2xx) comes back with a code and a reason, and - unless this
 * is a replay or a test-mode rehearsal - is recorded for replay so the payment does not vanish from the
 * funnel.
 */
export async function capturePaymentEvent(input: PaymentEventInput): Promise<PaymentCaptureResult> {
  const { only } = input;
  // Without a user or outside live mode there is no payment to store, and sendPaymentEvent says which it was.
  const inFunnel =
    only !== "posthog" && input.event === "payment_completed" && input.mode === "live" && Boolean(input.distinctId && input.supabaseClient);
  const done: PaymentCaptureResult = { ok: true };
  const [sent, stored] = await Promise.all([
    only === "funnel" ? done : sendPaymentEvent(input),
    inFunnel ? storeFunnelPayment(input) : done,
  ]);
  if (sent.ok && stored.ok) return sent;
  const result = sent.ok ? stored : sent;
  const missing: PaymentEventSink[] = [];
  if (!sent.ok) missing.push("posthog");
  if (!stored.ok) missing.push("funnel");
  // A rehearsal is not a payment fact: nothing was lost, so there is nothing to recover.
  if (result.code === "test_mode") return result;
  if (input.recordFailure === false) return result;
  const failedEventId = await recordCaptureFailure(input, result, missing);
  return failedEventId ? { ...result, failedEventId } : result;
}
