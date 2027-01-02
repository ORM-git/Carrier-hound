import type { AutoRenewConsent } from "./types";


import { createLogger } from "@/lib/observability/logger";
import { metaTrackInitiateCheckout, metaTrackPurchase } from "@/lib/analytics/metaPixel";

const log = createLogger({ context: { module: "billing/razorpay" } });

/**
 * Stable, groupable codes for a checkout that ended before the provider sheet could charge anything.
 * Analytics and ops group on these, so they are constants - never prose, never provider free text.
 */
export const CHECKOUT_FAILURE_CODES = {
  BILLING_DISABLED: "BILLING_DISABLED",
  NO_KEY: "NO_KEY",
  NO_SESSION: "NO_SESSION",
  ORDER_NETWORK: "ORDER_NETWORK",
  SUBSCRIPTION_NETWORK: "SUBSCRIPTION_NETWORK",
  SCRIPT_LOAD_FAILED: "SCRIPT_LOAD_FAILED",
  MODAL_OPEN_FAILED: "MODAL_OPEN_FAILED",
  PAYMENT_FAILED: "PAYMENT_FAILED",
} as const;

/** ORDER_<server code> for a refused order, ORDER_HTTP_<status> when the route sent no code. */
export function orderFailureCode(serverCode: unknown, status: number): string {
  const raw = typeof serverCode === "string" ? serverCode.trim() : "";
  const safe = raw.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 48);
  return safe ? `ORDER_${safe}` : `ORDER_HTTP_${Math.max(0, Math.trunc(status) || 0)}`;
}

/** SUBSCRIPTION_<server code> / SUBSCRIPTION_HTTP_<status> for the auto-renew route. */
export function subscriptionFailureCode(serverCode: unknown, status: number): string {
  const raw = typeof serverCode === "string" ? serverCode.trim() : "";
  const safe = raw.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 48);
  return safe ? `SUBSCRIPTION_${safe}` : `SUBSCRIPTION_HTTP_${Math.max(0, Math.trunc(status) || 0)}`;
}

/** PAYMENT_FAILED_<provider code> from the provider's own error entity, else PAYMENT_FAILED. */
export function paymentFailureCode(razorpayError: any): string {
  const raw =
    razorpayError && typeof razorpayError === "object" ? razorpayError.code || razorpayError.reason : "";
  const safe = typeof raw === "string" ? raw.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 48) : "";
  return safe ? `PAYMENT_FAILED_${safe}` : CHECKOUT_FAILURE_CODES.PAYMENT_FAILED;
}
/**
 * Loads Razorpay Standard Checkout SDK dynamically
 */
export function loadRazorpayScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve(false);
      return;
    }
    if ((window as any).Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export interface PendingPaymentConfirmation {
  orderId: string;
  paymentId: string;
  retry: () => Promise<void>;
}

export interface RazorpayCheckoutOptions {
  userId?: string;
  planCode?: string;
  addonCode?: string;
  /** Server-issued spin-to-unlock offer id (monthly first-month offer only). */
  offerId?: string;
  /** Typed promo code (first payment). Sent instead of offerId, never with it. */
  promoCode?: string;
  /** Order creation rejected the offer (HTTP 409 OFFER_EXPIRED/USED/INVALID/PLAN_MISMATCH). */
  onOfferRejected?: (code: string) => void;
  authToken?: string;
  userEmail?: string;
  userName?: string;
  userPhone?: string;
  onSuccess?: (result: { orderId: string; paymentId: string; verified: boolean }) => void;
  onError?: (err: any) => void;
  onPending?: (payment: PendingPaymentConfirmation) => void;
  onDismiss?: () => void;
  /** Analytics hook: called once the server has created the order, before the modal opens. Errors are swallowed. */
  onOrderCreated?: () => void;
  /** Analytics hook: the payment sheet's frame is on the page. Fires at most once per attempt. */
  onSheetVisible?: () => void;
  /** Analytics hook: no sheet frame appeared within the wait. Reports the wait it actually observed, once. */
  onSheetNotVisible?: (waitedMs: number) => void;
  /**
   * Failure hook: called once per exit that ends the checkout before a charge, with a stable code from
   * CHECKOUT_FAILURE_CODES. The message is the same text the user is shown. Errors are swallowed.
   */
  onFailure?: (code: string, message: string) => void;
}

/**
 * Did the payment sheet actually appear?
 *
 * Owner-facing problem, 19 Dec: a payment_started is recorded the moment the server creates the order, and the next
 * thing analytics can see is a completed or failed payment. Between the two there was nothing, so an abandoned checkout
 * could not be told apart from a sheet that never rendered - the 19 Dec review of the week's four abandoned checkouts
 * could say only "no failure was recorded".
 *
 * This watches for Razorpay's own frame after open() returns and reports exactly what it saw, not what it suspects:
 * `onSheetVisible` once a frame is on the page, or `onSheetNotVisible` with the time it waited when none appears. It
 * settles at most once per attempt, so a slow sheet cannot produce a burst, and it gives up quietly on a page that has
 * no document (tests, SSR).
 */
const SHEET_VISIBLE_TIMEOUT_MS = 8000;
const SHEET_VISIBLE_POLL_MS = 400;

export function watchForPaymentSheet(settle: {
  onSheetVisible?: () => void;
  onSheetNotVisible?: (waitedMs: number) => void;
}): void {
  if (typeof document === "undefined") return;
  const startedAt = Date.now();
  let settled = false;
  // The poll timer is held so the settle path can cancel it. The settled flag already stops it logically, but every
  // acquisition in a lifecycle scope is paired with a cleanup here (scripts/test-lifecycle-cleanup.ts enforces that),
  // and a cancelled timer is one fewer thing alive on a page the reader may have left mid-checkout.
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  const stopPolling = () => {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
  const done = (visible: boolean) => {
    if (settled) return;
    settled = true;
    stopPolling();
    try {
      if (visible) settle.onSheetVisible?.();
      else settle.onSheetNotVisible?.(Date.now() - startedAt);
    } catch {
      // never let reporting break checkout
    }
  };
  const framePresent = () => {
    // Razorpay renders its checkout in a frame it appends itself; the container carries its own class names, so the
    // frame source is the one stable signal, plus the standard-checkout container element.
    if (document.querySelector('iframe[src*="razorpay"]')) return true;
    return Boolean(document.querySelector(".razorpay-container, .razorpay-backdrop"));
  };
  // One arming site, so the acquisition and its cleanup sit in the same scope: clear any handle already held, then arm
  // the next poll. The settle path cancels the same handle, so no timer outlives the attempt either way.
  const armPoll = () => {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(tick, SHEET_VISIBLE_POLL_MS);
  };
  const tick = () => {
    pollTimer = null;
    if (settled) return;
    if (framePresent()) {
      done(true);
      return;
    }
    if (Date.now() - startedAt >= SHEET_VISIBLE_TIMEOUT_MS) {
      done(false);
      return;
    }
    armPoll();
  };
  armPoll();
}

/**
 * Initiates Razorpay checkout in browser via server-authoritative order creation and signature verification.
 * Passes ONLY planCode and/or addonCode — NO client-supplied amounts.
 * Fails safe immediately if NEXT_PUBLIC_BILLING_ENABLED !== "true" without making network calls.
 */
export async function openRazorpayCheckout(options: RazorpayCheckoutOptions = {}): Promise<void> {
  // One exit for every failure: a stable code for analytics and ops, and the message the caller shows.
  const fail = (code: string, message: string) => {
    try {
      options.onFailure?.(code, message);
    } catch {
      // never let reporting break checkout
    }
    options.onError?.(new Error(message));
  };

  // Flag-off gate: if billing is not enabled, do NOT make any call to /api/billing/razorpay/order
  if (process.env.NEXT_PUBLIC_BILLING_ENABLED !== "true") {
    fail(CHECKOUT_FAILURE_CODES.BILLING_DISABLED, "Payments not enabled. Billing is currently disabled.");
    return;
  }

  // Check Razorpay key configuration
  const keyId =
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ||
    process.env.RAZORPAY_KEY_ID;

  if (!keyId) {
    fail(CHECKOUT_FAILURE_CODES.NO_KEY, "Payments not enabled. Razorpay is not configured.");
    return;
  }

  // Auth token check
  let token = options.authToken;
  if (!token) {
    try {
      const { createClient } = await import("../supabase/client");
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      token = session?.access_token;
    } catch {
      // Fallback: token stays undefined
    }
  }

  if (!token) {
    fail(CHECKOUT_FAILURE_CODES.NO_SESSION, "Please sign in to proceed with payment.");
    return;
  }

  // 1. Load Razorpay Checkout SDK dynamically so checkout.js is fetched and window.Razorpay is defined
  const scriptPromise = loadRazorpayScript();

  // 2. Create order server-side via /api/billing/razorpay/order (server resolves pricing, client amounts ignored)
  let orderData: { orderId: string; amount: number; currency: string; keyId: string };
  try {
    const res = await fetch("/api/billing/razorpay/order", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        planCode: options.planCode,
        addonCode: options.addonCode,
        offerId: options.offerId,
        promoCode: options.promoCode,
      }),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const code = typeof errJson.code === "string" ? errJson.code : "";
      if (
        options.onOfferRejected &&
        ((res.status === 409 &&
          ["OFFER_EXPIRED", "OFFER_USED", "OFFER_INVALID", "OFFER_PLAN_MISMATCH", "OFFER_ORDER_PENDING"].includes(code)) ||
          code.startsWith("PROMO_"))
      ) {
        // Offer rejection takes over the flow (caller clears offer state and shows its own message).
        options.onOfferRejected(code);
        return;
      }
      fail(orderFailureCode(errJson.code, res.status), errJson.error || "Failed to create payment order");
      return;
    }

    orderData = await res.json();
  } catch (err: any) {
    fail(CHECKOUT_FAILURE_CODES.ORDER_NETWORK, err?.message || "Network error while creating payment order");
    return;
  }
  try { options.onOrderCreated?.(); } catch {}

  // Meta pixel: the sheet is about to open. Value is the server's order amount, not one this client invents.
  metaTrackInitiateCheckout({
    planCode: options.planCode ?? null,
    addonCode: options.addonCode ?? null,
    amountMinor: orderData.amount,
    currency: orderData.currency || "INR",
  });

  /**
   * Retire the order this attempt just created, so a reader who closes the sheet is not left with a row that nothing
   * will ever pick up (23 Dec 2026). Two facts make this the client's job and not a sweep's: the abandoned-order sweep
   * is off in production (its workflow step needs provider keys the repo does not have), and this is the only moment
   * anything knows the attempt ended without a payment.
   *
   * It is safe even when the reader pays afterwards - a sheet left open, a retried tab, a slow bank redirect. Both
   * /api/billing/razorpay/verify and the webhook reopen an `expired` row the provider proves was captured
   * (src/lib/billing/expiredOrderRecovery.ts) before fulfilling it, so retirement can never cost a reader access.
   *
   * Best effort, and never awaited by the reader's screen: a failed retirement leaves exactly today's behaviour.
   * The route is addressed by the provider order id because that is the only id this client is ever given.
   */
  const retireUnconfirmedOrder = async (): Promise<void> => {
    try {
      const { createClient } = await import("../supabase/client");
      const { data: { session } } = await createClient().auth.getSession();
      if (!session?.access_token) return;
      await fetch("/api/billing/orders/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ providerOrderId: orderData.orderId }),
      });
    } catch {
      // never let retirement break the reader's screen
    }
  };

  // 3. Ensure Razorpay Checkout SDK is ready
  const isLoaded = await scriptPromise;
  if (!isLoaded) {
    fail(CHECKOUT_FAILURE_CODES.SCRIPT_LOAD_FAILED, "Failed to load Razorpay payment gateway");
    return;
  }

  // 3. Open Razorpay Checkout modal
  let confirmationStarted = false;
  let confirmed = false;
  const razorpayOptions = {
    key: orderData.keyId || keyId,
    order_id: orderData.orderId,
    amount: orderData.amount, // Server-authoritative amount from order creation response
    currency: orderData.currency || "INR",
    name: "CareerMonke",
    description: options.addonCode ? "Pro Add-on Pack" : "CareerMonke Pro Pass",
    image: "/icon.png",
    prefill: {
      name: options.userName || "Candidate",
      email: options.userEmail || "",
      contact: options.userPhone || "",
    },
    theme: {
      color: "#2563EB",
    },
    handler: async function (response: any) {
      confirmationStarted = true;
      let checking = false;
      const pending = (message?: string) => {
        if (options.onPending) options.onPending({orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, retry: verify});
        else options.onError?.(new Error(message || "Payment confirmation pending. Do not pay again. Contact support with your payment reference."));
      };
      // Retry verification only. Never creates an order or reopens a charge. Signature stays in memory.
      const verify = async () => {
        if (checking || confirmed) return;
        checking = true;
        try {
          const {createClient} = await import("../supabase/client");
          const {data:{session}} = await createClient().auth.getSession();
          if (options.userId && session?.user?.id !== options.userId) {pending();return;}
          const verifyRes = await fetch("/api/billing/razorpay/verify", {
            method: "POST",
            headers: {"Content-Type": "application/json", Authorization: `Bearer ${session?.access_token || token}`},
            body: JSON.stringify({razorpay_order_id: response.razorpay_order_id, razorpay_payment_id: response.razorpay_payment_id, razorpay_signature: response.razorpay_signature, planCode: options.planCode, addonCode: options.addonCode}),
          });
          const data = await verifyRes.json().catch(() => ({}));
          if (!verifyRes.ok || !(data.verified === true || data.success === true)) {pending(data.error);return;}
          if (options.userId) {
            const {data:{session: current}} = await createClient().auth.getSession();
            if (current?.user?.id !== options.userId) {pending();return;}
          }
          confirmed = true;
          // Meta pixel: verified payment. Keyed by payment id, so a retried verification counts once.
          metaTrackPurchase({
            transactionId: response.razorpay_payment_id,
            planCode: options.planCode ?? null,
            addonCode: options.addonCode ?? null,
            amountMinor: orderData.amount,
            currency: orderData.currency || "INR",
          });
          options.onSuccess?.({orderId: response.razorpay_order_id, paymentId: response.razorpay_payment_id, verified: true});
        } catch (err: any) {pending(err?.message);}
        finally {checking = false;}
      };
      // Publish non-secret recovery references before the first network await.
      if (options.onPending) pending();
      await verify();
    },
    modal: {
      ondismiss: function () {
        // The reader closed the sheet without a payment result. Retire the order; a handler that already started
        // (confirmationStarted) owns the row instead, because a payment may really have gone through.
        if (!confirmationStarted) void retireUnconfirmedOrder();
        if (!confirmationStarted) options.onDismiss?.();
      },
    },
  };

  try {
    const rzp = new (window as any).Razorpay(razorpayOptions);
    if (typeof rzp.on === "function") {
      rzp.on("payment.failed", function (resp: any) {
        if (confirmationStarted) return;
        // A failed attempt is not a payment. Retire the order rather than leave a row the pricing page would describe
        // as an unconfirmed payment; the reader retries from the page, which creates a fresh order.
        void retireUnconfirmedOrder();
        const errorDesc =
          resp?.error?.description ||
          resp?.error?.reason ||
          "Payment failed. Please try again.";
        fail(paymentFailureCode(resp?.error), errorDesc);
      });
    }
    rzp.open();
    // What the reader's browser actually did with the sheet, so the next abandonment is a fact rather than a reading.
    watchForPaymentSheet({
      onSheetVisible: options.onSheetVisible,
      onSheetNotVisible: (waitedMs: number) => {
        // No sheet ever rendered, so this order cannot have been charged: retire it. A sheet that rendered late still
        // reaches the handler above, and a capture after retirement is reopened before fulfilment.
        if (!confirmationStarted) void retireUnconfirmedOrder();
        options.onSheetNotVisible?.(waitedMs);
      },
    });
  } catch (err: any) {
    fail(
      CHECKOUT_FAILURE_CODES.MODAL_OPEN_FAILED,
      err?.message || "Could not open the payment window. Please try again."
    );
  }
}

/**
 * Server-side / Webhook Signature Verification for Razorpay
 * Uses HMAC-SHA256 with RAZORPAY_WEBHOOK_SECRET
 */
export async function verifyRazorpayWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret: string
): Promise<boolean> {
  if (!rawBody || !signatureHeader || !secret) return false;

  try {
    const crypto = await import("crypto");
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");

    return crypto.timingSafeEqual(
      Buffer.from(expectedSignature, "utf8"),
      Buffer.from(signatureHeader, "utf8")
    );
  } catch (err) {
    log.error("Razorpay webhook signature verification error:", { error: err });
    return false;
  }
}

export interface RazorpaySubscriptionOptions {
  planCode: string;
  consent?: AutoRenewConsent;
  /** The claimed wheel offer pricing this checkout, when there is one: it decides the discounted plan server-side. */
  offerId?: string;
  authToken?: string;
  userEmail?: string;
  userName?: string;
  userPhone?: string;
  onSuccess?: (result: { subscriptionId: string; paymentId: string }) => void;
  onError?: (err: any) => void;
  onDismiss?: () => void;
  /** Analytics hook: called once the server has created the subscription, before the modal opens. Errors are swallowed. */
  onOrderCreated?: () => void;
  /** Analytics hook: the payment sheet's frame is on the page. Fires at most once per attempt. */
  onSheetVisible?: () => void;
  /** Analytics hook: no sheet frame appeared within the wait. Reports the wait it actually observed, once. */
  onSheetNotVisible?: (waitedMs: number) => void;
  /** Failure hook: one stable code per failed exit (see CHECKOUT_FAILURE_CODES). Errors are swallowed. */
  onFailure?: (code: string, message: string) => void;
}

/**
 * Initiates Razorpay checkout in browser in Subscription mode.
 * Creates subscription server-side via /api/billing/razorpay/subscription.
 * Unreachable when NEXT_PUBLIC_AUTORENEW_ENABLED !== "true".
 */
export async function openRazorpaySubscription(
  options: RazorpaySubscriptionOptions
): Promise<void> {
  // Same one-exit contract as the prepaid checkout: a stable code for analytics, one message for the user.
  const fail = (code: string, message: string) => {
    try {
      options.onFailure?.(code, message);
    } catch {
      // never let reporting break checkout
    }
    options.onError?.(new Error(message));
  };

  // Flag-off gate: if auto-renew or billing is disabled, fail immediately without network calls
  if (
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED !== "true" ||
    process.env.NEXT_PUBLIC_BILLING_ENABLED !== "true"
  ) {
    fail(CHECKOUT_FAILURE_CODES.BILLING_DISABLED, "Auto-renew subscriptions are currently disabled.");
    return;
  }

  const keyId =
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ||
    process.env.RAZORPAY_KEY_ID;

  if (!keyId) {
    fail(CHECKOUT_FAILURE_CODES.NO_KEY, "Payments not enabled. Razorpay is not configured.");
    return;
  }

  let token = options.authToken;
  if (!token) {
    try {
      const { createClient } = await import("../supabase/client");
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      token = session?.access_token;
    } catch {
      // Fallback
    }
  }

  if (!token) {
    fail(CHECKOUT_FAILURE_CODES.NO_SESSION, "Please sign in to proceed with payment.");
    return;
  }

  // 1. Create subscription server-side via /api/billing/razorpay/subscription
  let subData: { subscriptionId: string; keyId?: string };
  try {
    const res = await fetch("/api/billing/razorpay/subscription", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        planCode: options.planCode || "monthly",
        consent: options.consent,
        ...(options.offerId ? { offerId: options.offerId } : {}),
      }),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      fail(subscriptionFailureCode(errJson.code, res.status), errJson.error || "Failed to create subscription");
      return;
    }

    subData = await res.json();
  } catch (err: any) {
    fail(CHECKOUT_FAILURE_CODES.SUBSCRIPTION_NETWORK, err?.message || "Network error while creating subscription");
    return;
  }
  try { options.onOrderCreated?.(); } catch {}

  // Meta pixel: the sheet is about to open. A subscription mandate carries no amount here - the provider
  // charges on its own schedule - so this event has no value, and the first charge has none either.
  metaTrackInitiateCheckout({ planCode: options.planCode || "monthly", addonCode: null });

  // 2. Load Razorpay Checkout SDK
  const isLoaded = await loadRazorpayScript();
  if (!isLoaded) {
    fail(CHECKOUT_FAILURE_CODES.SCRIPT_LOAD_FAILED, "Failed to load Razorpay payment gateway");
    return;
  }

  /**
   * Retire the mandate this checkout opened, when the sheet closes without a payment result (2 Jan 2027, row 278).
   *
   * The prepaid path has done this since retirement existed; the auto-renew path never did, so an abandoned
   * subscription checkout left a `created` row and a live Razorpay mandate that nothing would ever close - the daily
   * sweep that would have caught it is off. The cancel route is the same one the prepaid path calls, addressed by the
   * mandate id: a subscription checkout's row carries `sub_...` in provider_order_id, and that route closes the mandate
   * at Razorpay BEFORE it closes the row, refusing with 409 when the mandate turns out to be authorised.
   *
   * Best effort, never awaited by the reader's screen, and never after the handler has run: a payment that reached the
   * handler may really have gone through, and cancelling its mandate would take away what the reader paid for.
   *
   * Whether the provider can call `handler` AFTER `ondismiss` is not an ordering it documents, and this flag does not
   * depend on the answer (2 Jan 2027, reviewer). If it happened, the retire request is already in flight - and the
   * cancel route closes the mandate at Razorpay only after asking, answering 409 ALREADY_AUTHORISED when the mandate is
   * paid or approved. So a paid mandate survives a dismissal that raced it, and that refusal is what protects the
   * reader, not this boolean. The boolean saves the request; the route makes it safe.
   */
  const retireUnconfirmedMandate = async (): Promise<void> => {
    try {
      let token = options.authToken;
      if (!token) {
        const { createClient } = await import("../supabase/client");
        const { data: { session } } = await createClient().auth.getSession();
        token = session?.access_token;
      }
      if (!token) return;
      await fetch("/api/billing/orders/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ providerOrderId: subData.subscriptionId }),
      });
    } catch {
      // never let retirement break the reader's screen
    }
  };

  // 3. Open Razorpay Checkout modal in subscription mode
  let confirmationStarted = false;
  const razorpayOptions = {
    key: subData.keyId || keyId,
    subscription_id: subData.subscriptionId,
    name: "CareerMonke",
    description: "CareerMonke Pro Auto-Renew",
    image: "/icon.png",
    prefill: {
      name: options.userName || "Candidate",
      email: options.userEmail || "",
      contact: options.userPhone || "",
    },
    theme: {
      color: "#2563EB",
    },
    handler: function (response: any) {
      // From here the mandate may be charged, so nothing retires it: the dismiss that follows a paid checkout is not an
      // abandonment (same rule the prepaid path applies).
      confirmationStarted = true;
      // Meta pixel: the mandate is authorised. No value: the client never sees the charged amount.
      metaTrackPurchase({
        transactionId: response.razorpay_payment_id || response.razorpay_subscription_id || subData.subscriptionId,
        planCode: options.planCode || "monthly",
        addonCode: null,
      });
      options.onSuccess?.({
        subscriptionId: response.razorpay_subscription_id || subData.subscriptionId,
        paymentId: response.razorpay_payment_id || "",
      });
    },
    modal: {
      ondismiss: function () {
        // The reader closed the sheet without a payment result. Retire the mandate; a handler that already started owns
        // it instead, because a payment may really have gone through.
        if (!confirmationStarted) void retireUnconfirmedMandate();
        options.onDismiss?.();
      },
    },
  };

  try {
    const rzp = new (window as any).Razorpay(razorpayOptions);
    if (typeof rzp.on === "function") {
      rzp.on("payment.failed", function (resp: any) {
        if (confirmationStarted) return;
        // A failed attempt is not a payment: retire the mandate rather than leave one that can still be charged.
        void retireUnconfirmedMandate();
        const errorDesc =
          resp?.error?.description ||
          resp?.error?.reason ||
          "Subscription payment failed. Please try again.";
        fail(paymentFailureCode(resp?.error), errorDesc);
      });
    }
    rzp.open();
    // What the reader's browser actually did with the sheet, so the next abandonment is a fact rather than a reading.
    watchForPaymentSheet({
      onSheetVisible: options.onSheetVisible,
      onSheetNotVisible: (waitedMs: number) => {
        // No sheet ever rendered, so this mandate cannot have been authorised: retire it, as the prepaid path does.
        if (!confirmationStarted) void retireUnconfirmedMandate();
        options.onSheetNotVisible?.(waitedMs);
      },
    });
  } catch (err: any) {
    fail(
      CHECKOUT_FAILURE_CODES.MODAL_OPEN_FAILED,
      err?.message || "Could not open the payment window. Please try again."
    );
  }
}
