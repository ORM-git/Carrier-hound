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
 * Best effort and never blocking: one short-timeout POST, every failure swallowed, the caller's response is
 * unchanged either way. Exactly once per order comes from the caller (the fulfilment RPC's already_paid /
 * already_processed paths return before calling this) with `$insert_id` as a second line of defence against
 * a provider retry landing twice.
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
}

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

/**
 * Send one billing event. Returns true only when PostHog accepted it; every other outcome (no key, test
 * mode, no user id, network error, timeout, non-2xx) returns false and changes nothing for the caller.
 */
export async function capturePaymentEvent(input: PaymentEventInput): Promise<boolean> {
  try {
    if (!input.distinctId) return false;
    // A test-mode order is a checkout rehearsal, not a payment: never counted, never a person property.
    if (input.mode !== "live") return false;
    const config = resolvePostHogConfig(input.env);
    if (!config) return false;

    const body = JSON.stringify(buildPaymentEventPayload(input, config.key));
    const fetchFn = input.fetchFn || (typeof fetch === "function" ? fetch : null);
    if (!fetchFn) return false;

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

    const res = await fetchFn(`${config.host}/capture/`, init);
    return Boolean(res && (res as Response).ok);
  } catch {
    return false;
  }
}
