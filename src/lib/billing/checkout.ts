import { createClient } from "../supabase/client";
import { openRazorpayCheckout, openRazorpaySubscription as openRazorpaySubscriptionGateway } from "./razorpay";
import type { PendingPaymentConfirmation } from "./razorpay";
import type { AutoRenewConsent } from "./types";
import { reloadedBeforePayment } from "@/lib/build/staleBuild";

export interface CheckoutResult {
  success: boolean;
  error?: string;
}

/**
 * High-level Pro checkout orchestrator.
 * 1. Verifies visitor authentication state:
 *    - If signed out: redirects to /login?next=... to sign in first.
 * 2. For signed-in users:
 *    - Executes real Razorpay checkout with server-authoritative order creation and verification.
 * 3. On success:
 *    - Navigates past the paywall to the unlocked Pro experience.
 */
export async function handleProCheckout(
  options: {
    planCode?: string;
    addonCode?: string;
    offerId?: string;
    promoCode?: string;
    redirectTarget?: string;
    onStart?: () => void;
    onError?: (errorMsg: string) => void;
    onSuccess?: () => void;
    onPending?: (payment: PendingPaymentConfirmation) => void;
    onDismiss?: () => void;
    onOfferRejected?: (code: string) => void;
    onOrderCreated?: () => void;
    /** Failure hook: one stable code per failed exit, so a Buy that never reaches the sheet is recorded. */
    onFailure?: (code: string, message: string) => void;
    /** Analytics hooks: did the payment sheet's frame actually reach the page, and how long it waited if not. */
    onSheetVisible?: () => void;
    onSheetNotVisible?: (waitedMs: number) => void;
  } = {}
) {
  const {
    planCode = options.addonCode ? undefined : "monthly",
    addonCode,
    offerId,
    promoCode,
    redirectTarget,
    onStart,
    onError,
    onSuccess,
    onPending,
    onDismiss,
    onOfferRejected,
    onOrderCreated,
    onFailure,
    onSheetVisible,
    onSheetNotVisible,
  } = options;

  const supabase = createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user || (await supabase.auth.getUser()).data.user;

  const currentPath = typeof window !== "undefined"
    ? window.location.pathname + window.location.search
    : "/jobs";
  const target = redirectTarget || currentPath;

  // 1. If visitor is NOT signed in, send them through sign-in first
  if (!user) {
    onFailure?.("NO_SESSION", "Please sign in to proceed with payment.");
    const loginUrl = `/login?next=${encodeURIComponent(target)}`;
    if (typeof window !== "undefined") {
      window.location.href = loginUrl;
    }
    return;
  }

  if (await reloadedBeforePayment()) return;

  onStart?.();

  // 2. Open Razorpay checkout modal
  await openRazorpayCheckout({
    userId: user.id,
    planCode,
    addonCode,
    offerId,
    promoCode,
    onOfferRejected,
    onOrderCreated,
    onFailure,
    onSheetVisible,
    onSheetNotVisible,
    authToken: session?.access_token,
    userEmail: user.email,
    userName: user.user_metadata?.full_name,
    onSuccess: () => {
      onSuccess?.();
      if (typeof window !== "undefined") {
        window.location.href = target;
      }
    },
    onError: (err: any) => {
      onError?.(err?.message || "Payment processing failed. Please try again.");
    },
    onPending,
    onDismiss: () => {
      onDismiss?.();
    },
  });
}

/**
 * High-level Auto-Renew Subscription checkout orchestrator.
 * 1. Checks NEXT_PUBLIC_AUTORENEW_ENABLED and NEXT_PUBLIC_BILLING_ENABLED flags.
 * 2. Verifies authentication state (redirects to /login if signed out).
 * 3. Opens Razorpay modal in subscription mode.
 * 4. Unreachable when the auto-renew flag is off.
 */
export async function openRazorpaySubscription(
  options: {
    planCode?: string;
    consent?: AutoRenewConsent;
    /** The claimed wheel offer pricing this checkout, when there is one. */
    offerId?: string;
    redirectTarget?: string;
    onStart?: () => void;
    onError?: (errorMsg: string) => void;
    onSuccess?: () => void;
    onDismiss?: () => void;
    onOrderCreated?: () => void;
    onFailure?: (code: string, message: string) => void;
    /** Analytics hooks: did the payment sheet's frame actually reach the page, and how long it waited if not. */
    onSheetVisible?: () => void;
    onSheetNotVisible?: (waitedMs: number) => void;
  } = {}
) {
  if (
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED !== "true" ||
    process.env.NEXT_PUBLIC_BILLING_ENABLED !== "true"
  ) {
    options.onError?.("Auto-renew subscriptions are currently disabled.");
    return;
  }

  const {
    planCode = "monthly",
    consent,
    offerId,
    redirectTarget,
    onStart,
    onError,
    onSuccess,
    onDismiss,
    onOrderCreated,
    onFailure,
    onSheetVisible,
    onSheetNotVisible,
  } = options;

  if (!consent || !consent.agreed) {
    options.onError?.("Explicit auto-renew consent is required to create a subscription.");
    return;
  }

  const supabase = createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user || (await supabase.auth.getUser()).data.user;

  const currentPath = typeof window !== "undefined"
    ? window.location.pathname + window.location.search
    : "/pricing";
  const target = redirectTarget || currentPath;

  if (!user) {
    onFailure?.("NO_SESSION", "Please sign in to proceed with payment.");
    const loginUrl = `/login?next=${encodeURIComponent(target)}`;
    if (typeof window !== "undefined") {
      window.location.href = loginUrl;
    }
    return;
  }

  if (await reloadedBeforePayment()) return;

  onStart?.();

  await openRazorpaySubscriptionGateway({
    planCode,
    consent,
    offerId,
    onOrderCreated,
    onFailure,
    onSheetVisible,
    onSheetNotVisible,
    authToken: session?.access_token,
    userEmail: user.email,
    userName: user.user_metadata?.full_name,
    onSuccess: () => {
      onSuccess?.();
      if (typeof window !== "undefined") {
        window.location.href = target;
      }
    },
    onError: (err: any) => {
      onError?.(err?.message || "Subscription processing failed. Please try again.");
    },
    onDismiss: () => {
      onDismiss?.();
    },
  });
}
