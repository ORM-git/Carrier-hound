"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import { cnTokens } from "@/components/ui/cn-tokens";
import {
  PLANS,
  PAID_PLANS_DISPLAY_ORDER,
  formatPriceINR,
  PREPAID_PRICE_SUMMARY,
  PLAN_PRICING,
} from "@/config/plans";
import { getProAccessStatus } from "@/lib/billing/subscription";
import { createClient } from "@/lib/supabase/client";
import type { User, Session, AuthChangeEvent } from "@supabase/supabase-js";
import { BreadcrumbJsonLd } from "@/components/seo/BreadcrumbJsonLd";
import { handleProCheckout, openRazorpaySubscription } from "@/lib/billing/checkout";
import { mayStartAutoRenewCheckout, needsAutoRenewConsent } from "@/lib/billing/autorenewConsent";
import { phCapture } from "@/lib/analytics/posthog";
import {getRazorpayKeyMode} from "@/lib/billing/mode";
import PaymentProcessingNotice, {type PendingPayment} from "@/components/billing/PaymentProcessingNotice";
import UnconfirmedOrdersNotice from "@/components/billing/UnconfirmedOrdersNotice";
import PricingOffer from "@/components/billing/PricingOffer";
import { getOwnedPlan, OWNED_PLAN_RANK, type OwnedPlan, type OwnedPlanState } from "@/lib/billing/ownedPlan";
import { listReturnPath, safeInternalPath } from "@/lib/billing/returnTo";
import { DEMO_MARKER_PARAM, DEMO_MARKER_VALUE, demoOnboardingHref, isDemoOriginTarget } from "@/lib/demo/demoFunnel";
import { toast } from "react-toastify";

// Every plan unlocks the same product: full access to job listings.
// List copy from the owner's pricing HTML (5 Dec 2026), kept exactly.
const JOB_LISTING_FEATURES = [
  "Hidden roles you won't find on job boards",
  "Fewer applicants per role, so you stand out",
  "Better odds of hearing back for interviews",
  "Send your application straight to the people hiring",
  "Listings link to the employer's own posting",
  "Filters for role, location and job type",
  "Salary data where available",
];

const policyLinks = [
  { href: "/terms-and-conditions", label: "Terms & Conditions" },
  { href: "/refund-policy", label: "Cancellation & Refund Policy" },
  { href: "/privacy-policy", label: "Privacy Policy" },
  { href: "/contact", label: "Contact Us" },
];

// Owner's mobile pricing design (4 Dec): per-day framing and billed line on the card.
// Prices always come from the plan config; only the framing is mobile-only.
const MOBILE_PLAN_DISPLAY: Record<string, { unit: string; billed: string; short: string; first: string; renew: string }> = {
  weekly: { unit: "/week", billed: "billed weekly", short: "/wk", first: "first week", renew: "/week" },
  monthly: { unit: "/month", billed: "billed monthly", short: "/mo", first: "first month", renew: "/month" },
  quarterly: { unit: "/3 mo", billed: "billed every 3 months", short: "/3 mo", first: "first 3 months", renew: " every 3 months" },
};
// Owner's 5 Dec pricing HTML: a claimed offer takes its percent off the first period of every plan.
const offerPriceINR = (priceInr: number, percent: number) => Math.round(priceInr * (1 - percent / 100));
const perDayINR = (priceInr: number, days: number) =>
  `\u20B9${Math.round(priceInr / days).toLocaleString("en-IN")}`;
// Period end shown to a reader who already owns a plan. Same locale and timezone everywhere on the site.
const formatPlanEnd = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

/**
 * True when the payment's return path points at one job rather than at the feed.
 *
 * The apply flow hands over "/jobs?id=<id>" (and the retired detail links "/jobs/<slug>"), so those are jobs.
 * The feed ("/jobs", with or without filters) is not, and neither is the onboarding hand-off the paid gate
 * sends a new account with ("/onboarding?next=/jobs"). Only a job gets told it came from a job.
 */
const isJobReturnPath = (path: string | null): boolean => {
  if (!path) return false;
  const [pathname, query = ""] = path.split("?");
  if (pathname !== "/jobs") return pathname.startsWith("/jobs/") && pathname !== "/jobs/";
  return new URLSearchParams(query).has("id");
};

export default function PricingPage() {
  const [user, setUser] = useState<User | null>(null);
  const [isPro, setIsPro] = useState(false);
  const [authReady, setAuthReady] = useState(false);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  // Plan-lock UI (owner decision 4 Dec): the plan the user owns, from /api/billing/plan-eligibility.
  // null = the read has not answered yet; status "error" = it failed, and the page says so instead
  // of presenting every plan as buyable to someone who already owns one.
  const [ownedPlanState, setOwnedPlanState] = useState<OwnedPlanState | null>(null);
  const ownedPlan: OwnedPlan = ownedPlanState?.plan ?? null;

  useEffect(() => {
    let mounted = true;
    let authVersion = 0;
    const checkAuthAndPro = async () => {
      const version = ++authVersion;
      try {
        const supabase = createClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!mounted || version !== authVersion) return;

        setUser(session?.user || null);
        setAccessToken(session?.access_token ?? null);
        setAuthReady(true);
        if (!session?.user) setIsPro(false);
        if (session?.user) {
          setUser(session.user);
          const proStatus = await getProAccessStatus(session.user.id);
          if (!mounted || version !== authVersion) return;
          setIsPro(proStatus.isPro);
        }
      } catch (err) {
        console.warn("[Pricing] Auth / Pro check failed:", err);
      }
    };

    checkAuthAndPro();
    let authRefreshTimer: ReturnType<typeof setTimeout> | undefined;
    const auth = createClient().auth;
    let subscription: {unsubscribe: () => void} | undefined;
    if (auth.onAuthStateChange) {
    const {data} = auth.onAuthStateChange((_event: AuthChangeEvent, session: Session | null) => {
      if (!mounted) return;
      ++authVersion;
      setAuthReady(false);
      setUser(session?.user || null);
      setAccessToken(session?.access_token ?? null);
      setIsPro(false);
      // Do not await Supabase calls inside its auth callback.
      if (authRefreshTimer !== undefined) clearTimeout(authRefreshTimer);
      authRefreshTimer = setTimeout(() => { if (mounted) void checkAuthAndPro(); }, 0);
    });
    subscription = data.subscription;
    }

    const handleAuthUpdated = () => { setAuthReady(false);void checkAuthAndPro(); };
    const handleProUpdated = () => {
      void checkAuthAndPro();
    };
    window.addEventListener("careermonke_pro_updated", handleProUpdated);
    window.addEventListener("careermonke_auth_updated", handleAuthUpdated);

    return () => {
      mounted = false;
      subscription?.unsubscribe();
      if (authRefreshTimer !== undefined) clearTimeout(authRefreshTimer);
      window.removeEventListener("careermonke_pro_updated", handleProUpdated);
      window.removeEventListener("careermonke_auth_updated", handleAuthUpdated);
    };
  }, []);

  const isBillingEnabled = process.env.NEXT_PUBLIC_BILLING_ENABLED === "true";
  const isAutoRenewEnabled = process.env.NEXT_PUBLIC_AUTORENEW_ENABLED === "true";
  const [autoRenewConsent, setAutoRenewConsent] = useState(false);
  // Mobile plan picker: Monthly (middle tier) preselected; selecting never starts checkout.
  const [selectedPlan, setSelectedPlan] = useState<string>("monthly");

  // Spin-to-unlock offer (owner's design): a claimed offer discounts the first period of any plan;
  // the payment server re-validates the offerId and computes the charge.
  type ClaimedOffer = { offer: number; firstMonth: number; regular: number; offerId: string | null };
  const [offer, setOffer] = useState<ClaimedOffer | null>(null);
  /**
   * A discount the page had to drop before checkout (25 Dec 2026): a guest's local 40% that the signed-in account
   * could not be given. The reader is told in words rather than charged a price they were never shown.
   */
  const [offerNotice, setOfferNotice] = useState("");
  // Where a confirmed payment sends the reader (owner, 14 Dec: applying to a job leads here with
  // ?next=<job path>). Read from the query string once on mount and only ever a same-site path.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    if (typeof window === "undefined") return;
    setReturnTo(safeInternalPath(new URLSearchParams(window.location.search).get("next")));
  }, []);
  // Owner, 19 Dec 2026 (app chat): "view job ke baad sign up ke baad catagory choose then view demo me 5 then payment
  // then onboarding" - the demo's pricing visit is the step BEFORE onboarding now, not the last step of the funnel. So
  // a completed payment on it lands on the demo's own onboarding arrival, which asks for the resume and then hands the
  // reader on: to the feed, or to the job they tapped inside the demo. The 14 Dec order sent this reader straight to
  // /jobs because onboarding had already happened before payment, and that is the half this reverses. Every other
  // arrival keeps the return path it already had.
  const [fromDemoFunnel, setFromDemoFunnel] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    setFromDemoFunnel(new URLSearchParams(window.location.search).get(DEMO_MARKER_PARAM) === DEMO_MARKER_VALUE);
  }, []);
  const demoPaidDestination = demoOnboardingHref(isJobReturnPath(returnTo) ? (returnTo as string) : "/jobs");
  const paidDestination =
    fromDemoFunnel || isDemoOriginTarget(returnTo) ? demoPaidDestination : returnTo || "/pricing";
  // Typed promo code: a checked code shows as an offer (same display) and is sent as promoCode instead of offerId.
  // A promo code and the spin offer are alternatives; applying one replaces the other.
  const [promoCode, setPromoCode] = useState<string | null>(null);
  const promoRef = useRef<string | null>(null);
  promoRef.current = promoCode;
  const [promoInput, setPromoInput] = useState("");
  const [promoBusy, setPromoBusy] = useState(false);
  const [promoMsg, setPromoMsg] = useState("");
  /* A code typed on an earlier visit used to be restored into this field, so a reader could press Apply on a code they
     had not typed today (live walk, 18 Dec). The field starts empty and stays empty until someone types in it. */
  const [promoNeedsSignIn, setPromoNeedsSignIn] = useState(false);
  function removePromo() {
    setPromoCode(null);
    setOffer(null);
    setPromoMsg("");
  }
  async function applyPromo() {
    const code = promoInput.trim();
    if (!code || promoBusy) return;
    setPromoBusy(true);
    setPromoMsg("");
    setPromoNeedsSignIn(false);
    try {
      const { data: { session } } = await createClient().auth.getSession();
      if (!session) {
        /* A guest's code cannot be checked: /api/billing/promo/check needs their session. This used to send them to
           /login with no word, which reads as "your code was rejected" (live walk, 18 Dec: ZZZ999 produced a silent
           bounce and the code was still in the field on the way back). Say what is true, and offer the door. */
        setPromoMsg("Promo codes are checked against your account. Sign in to apply this code.");
        setPromoNeedsSignIn(true);
        setPromoBusy(false);
        return;
      }
      const res = await fetch("/api/billing/promo/check", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ code, planCode: "monthly" }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPromoMsg(
          out.code === "PROMO_FIRST_PAYMENT_ONLY" ? "Promo codes work on your first payment only."
          : out.code === "RATE_LIMITED" ? "Too many tries. Please wait a bit."
          : "This promo code cannot be applied."
        );
      } else if (out.percent === 100) {
        // A full-grant code (owner, 18 Dec) has no amount to charge, so there is no payment sheet to open:
        // the server writes the order row at zero and fulfils it, and the reader is Pro when the answer lands.
        // Same field, same page - the code is simply finished here instead of at the Pay button.
        const redeem = await fetch("/api/billing/promo/redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ code, planCode: "monthly" }),
        });
        const granted = await redeem.json().catch(() => ({}));
        if (redeem.ok && granted.granted) {
          setPromoCode(null);
          setOffer(null);
          setPromoMsg("Code accepted. Your Pro access is unlocked.");
          setIsPro(true);
          // Owner walk, 19 Dec 2026 on cac71e89: a 100%-off code IS the payment step, and the page used to stop here -
          // the reader was Pro, nothing moved, and the only forward control was "Back to jobs", so onboarding was
          // never offered. A granted code now leaves by the same destination a completed checkout would have used.
          if (paidDestination && paidDestination !== "/pricing") {
            window.location.assign(paidDestination);
          }
        } else {
          setPromoMsg(
            granted.code === "PROMO_EXHAUSTED" ? "This code has been fully claimed."
            : granted.code === "PROMO_FIRST_PAYMENT_ONLY" ? "Promo codes work on your first payment only."
            : granted.code === "RATE_LIMITED" ? "Too many tries. Please wait a bit."
            : granted.code === "GRANT_FAILED" ? "Your code was accepted, but unlocking Pro failed. Please try again."
            : "This promo code cannot be applied."
          );
        }
      } else {
        setPromoCode(code);
        setOffer({ offer: out.percent, firstMonth: out.discountedPaise / 100, regular: out.regularPaise / 100, offerId: null });
        setSelectedPlan("monthly");
      }
    } catch {
      setPromoMsg("Could not check the code. Please try again.");
    }
    // Reset after the try/catch (the purchase-lock policy test forbids a cleanup block on this page).
    setPromoBusy(false);
  }
  // "Use promo code" on the entry choice: bring the promo box into view (no autofocus on touch devices).
  // The offer widget also reports whether this reader can still reach the wheel; the "Try your luck"
  // entry below the promo box renders from that, so the discount stays reachable after the entry
  // sheet has been dismissed instead of only during the first moment of the first visit.
  const [offerEligible, setOfferEligible] = useState(false);
  useEffect(() => {
    const onUsePromo = () => {
      const el = document.getElementById("promo-code");
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      if (window.matchMedia("(pointer: fine)").matches) (el as HTMLInputElement).focus({ preventScroll: true });
    };
    const onOfferEligible = (e: Event) =>
      setOfferEligible(Boolean((e as CustomEvent<{ eligible?: boolean }>).detail?.eligible));
    document.addEventListener("cm:use-promo", onUsePromo);
    document.addEventListener("cm:offer-eligible", onOfferEligible);
    return () => {
      document.removeEventListener("cm:use-promo", onUsePromo);
      document.removeEventListener("cm:offer-eligible", onOfferEligible);
    };
  }, []);
  useEffect(() => {
    const onClaimed = (e: Event) => {
      setPromoCode(null);
      setOffer((e as CustomEvent<ClaimedOffer>).detail);
      setSelectedPlan("monthly");
    };
    const onExpired = () => { if (!promoRef.current) setOffer(null); };
    const onReset = () => {
      setPromoCode(null);
      setOffer(null);
      setSelectedPlan("monthly");
    };
    const onGetPlan = () => {
      const checked = document.querySelector<HTMLInputElement>(
        '[data-testid="mobile-plan-picker"] input[type="radio"]:checked'
      );
      const id = checked?.value || "monthly";
      document.querySelector(`[data-plan-card="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    };
    let ownedPlanLive = true;
    if (authReady) {
      void getOwnedPlan(accessToken).then((state) => {
        if (ownedPlanLive) setOwnedPlanState(state);
      });
    }
    document.addEventListener("cm:offer-claimed", onClaimed);
    document.addEventListener("cm:offer-expired", onExpired);
    document.addEventListener("cm:offer-reset", onReset);
    document.addEventListener("cm:get-plan", onGetPlan);
    return () => {
      ownedPlanLive = false;
      document.removeEventListener("cm:offer-claimed", onClaimed);
      document.removeEventListener("cm:offer-expired", onExpired);
      document.removeEventListener("cm:offer-reset", onReset);
      document.removeEventListener("cm:get-plan", onGetPlan);
    };
  }, [authReady, accessToken]);

  // Single synchronous purchase lock shared by all plan buttons
  const checkoutLockRef = useRef<boolean>(false);
  const [loadingCheckout, setLoadingCheckout] = useState<string | null>(null);
  const [pendingPayment, setPendingPayment] = useState<PendingPayment | null>(null);
  const [recoveryReadyKey, setRecoveryReadyKey] = useState<string | null | undefined>(undefined);
  const expectedRecoveryKey = user?.id ? `cm_pending_payment:${user.id}` : null;
  const recoveryReady = recoveryReadyKey === expectedRecoveryKey;
  const isCheckoutLocked = !authReady || !recoveryReady || checkoutLockRef.current || loadingCheckout !== null;

  // Keep only non-secret references across refresh, never the payment signature or bearer token.
  const activeUserRef = useRef<string | null>(null);
  const ownerGenerationRef = useRef(0);
  if (activeUserRef.current !== (user?.id || null)) ++ownerGenerationRef.current;
  activeUserRef.current = user?.id || null;
  const pendingKey = user?.id ? `cm_pending_payment:${user.id}` : null;
  const recoveryOwnerRef = useRef<string | null>(null);
  useEffect(() => {
    if (recoveryOwnerRef.current && recoveryOwnerRef.current !== pendingKey) {
      setPendingPayment(null);checkoutLockRef.current=false;setLoadingCheckout(null);
      if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
    }
    recoveryOwnerRef.current = pendingKey;
    setRecoveryReadyKey(pendingKey);
    if (!pendingKey || !user?.id) return;
    const recoveryGeneration = ownerGenerationRef.current;
    let refs: {orderId:string;paymentId:string};
    try {
      const saved = sessionStorage.getItem(pendingKey);
      if (!saved) return;
      refs = JSON.parse(saved);
      if (typeof refs.orderId !== "string" || typeof refs.paymentId !== "string") return;
    } catch { return; }
    checkoutLockRef.current = true;
    setLoadingCheckout("confirmation");
    // The confirmation panel is a payment screen too, so the drawer is told a checkout is open while it is up.
    if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-open"));
    setPendingPayment({...refs, retry: async () => {
      // After a refresh the signature is deliberately gone. Read the owner's recorded order only.
      let data: {status?:string; plan_code?:string|null; addon_code?:string|null}|null = null, error: unknown = null;
      try {
        const mode=getRazorpayKeyMode(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID);
        if(mode==="unknown")return;
        const result = await createClient().from("payment_orders").select("status, plan_code, addon_code").eq("user_id",user.id).eq("provider_order_id",refs.orderId).eq("mode",mode).maybeSingle();
        data=result.data;error=result.error;
      } catch {return;}
      if (activeUserRef.current !== user.id || ownerGenerationRef.current !== recoveryGeneration) return;
      if (!error && data?.status === "paid") {
        // No payment_completed here: the server fires it from the fulfilment that confirmed the payment, once per
        // order, with $insert_id. A client copy of the same fact would double count every browser checkout.
        try {sessionStorage.removeItem(pendingKey)} catch {}
        setPendingPayment(null);checkoutLockRef.current=false;setLoadingCheckout(null);
        if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
        window.dispatchEvent(new Event("careermonke_pro_updated"));
      }
    }});
  }, [pendingKey, user?.id]);

  /**
   * After a failed or expired verification the Buy buttons stayed locked and the only exits were another read of the
   * same payment or the history page (25 Dec 2026). The lock must not lift by itself - the reader may already have
   * been charged - so it lifts only when the reader says the money did not leave their account. Every press is
   * recorded with the order id, because the reader who was in fact debited and presses it can pay twice and that has
   * to be findable afterwards.
   */
  const restartAfterUnconfirmedPayment = () => {
    phCapture("payment_restart_pressed", {
      order_id: pendingPayment?.orderId ?? null,
      payment_id: pendingPayment?.paymentId ?? null,
      stage: "confirmation",
      source: "pricing",
    });
    if (pendingKey) try { sessionStorage.removeItem(pendingKey); } catch {}
    setPendingPayment(null);
    checkoutLockRef.current = false;
    setLoadingCheckout(null);
    if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
  };

  // Every failed checkout leaves one stable code behind (payment_failed.code), so a Buy that never reaches
  // the payment sheet is visible in analytics instead of silently missing from the funnel.
  const reportCheckoutFailure = (code: string, plan?: string, mode?: string) => {
    phCapture("payment_failed", {
      code,
      plan: plan || selectedPlan,
      mode: mode || "one_time",
      stage: "checkout",
      source: "pricing",
    });
  };

  /**
   * The offer on screen, made real against the signed-in account before any money moves (25 Dec 2026).
   *
   * The page can be showing a guest's local 40% while the account is signed in - the reader spun signed out and
   * signed in from another tab - and a guest's offer has no server id, so /api/billing/razorpay/order priced the
   * request at the regular amount while the page showed the discounted one (Rs 479 on screen, Rs 799 on Razorpay).
   * An offer without a server id is replaced here by the account's own offer, which the issue route returns
   * idempotently. When there is none to be had the discount is cleared and the page says so; it never silently
   * charges the higher number.
   */
  async function resolveOfferForSignedInSession(): Promise<{ ok: true; offerId?: string } | { ok: false }> {
    let token: string | null = null;
    try {
      const { data: { session } } = await createClient().auth.getSession();
      token = session?.access_token ?? null;
    } catch {}
    // Signed out: this click becomes a sign-in and nothing is charged, so there is no price to reconcile.
    if (!token) return { ok: true };
    try {
      const res = await fetch("/api/billing/offer", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = await res.json().catch(() => ({}));
      const issued = body?.offer;
      if (res.ok && issued && issued.status === "active") {
        setOffer({
          offer: issued.percent,
          firstMonth: issued.discountedPaise / 100,
          regular: issued.regularPaise / 100,
          offerId: issued.id,
        });
        setOfferNotice("");
        return { ok: true, offerId: issued.id };
      }
    } catch {}
    setOffer(null);
    setPromoCode(null);
    setOfferNotice("This discount is not available on your account. The regular price is shown now.");
    return { ok: false };
  }

  const handleBuyPlan = async (planCode: string) => {
    phCapture("upgrade_clicked", { plan: planCode });
    if (!authReady || !recoveryReady) {
      phCapture("payment_click_blocked", { reason: "session_not_ready", plan: planCode });
      toast.error("Please wait a moment while we finish loading your account, then try again.");
      return;
    }
    if (!isBillingEnabled) {
      toast.error("Payments not enabled. Billing is currently disabled.");
      return;
    }
    // Synchronous in-flight guard: acquired before any auth await
    if (checkoutLockRef.current || loadingCheckout !== null) {
      // A click that lands while another checkout holds the lock used to be silent. Say so instead.
      phCapture("payment_click_blocked", { reason: "checkout_in_progress", plan: planCode });
      toast.error("A checkout is already open. Finish or close it first.");
      return;
    }
    checkoutLockRef.current = true;
    setLoadingCheckout(planCode);
    // Tell the offer drawer a checkout is open, so it cannot open over Razorpay's payment sheet.
    if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-open"));

    const resetLock = () => {
      checkoutLockRef.current = false;
      setLoadingCheckout(null);
      if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("cm:checkout-closed"));
    };

    let currentUser = user;
    if (!currentUser) {
      try {
        const supabase = createClient();
        const {
          data: { session },
        } = await supabase.auth.getSession();
        currentUser = session?.user || null;
      } catch {}
    }

    if (!currentUser) {
      resetLock();
      const loginUrl = `/login?returnTo=${encodeURIComponent("/pricing")}`;
      if (typeof window !== "undefined") {
        window.location.href = loginUrl;
      }
      return;
    }

    // Recheck the resolved account, never start a second charge ahead of recovery hydration.
    try {
      if (sessionStorage.getItem(`cm_pending_payment:${currentUser.id}`)) {
        checkoutLockRef.current = true;
        setLoadingCheckout("confirmation");
        // No announcement here: this handler already told the drawer a checkout was open before it read the storage,
        // and this branch returns with the lock still held, so the drawer stays shut for the panel below. Removing
        // that line changes no test outcome - checked by mutation - which is how we know it is the same fact.
        phCapture("payment_click_blocked", { reason: "pending_payment", plan: planCode });
        toast.error("A payment is already being confirmed. Use the panel below to check it.");
        return;
      }
    } catch {
      // With unreadable recovery storage we cannot establish that another payment is safe.
      resetLock();
      toast.error("Could not check pending payments. Please check payment history before trying again.");
      return;
    }

    /* Consent decision (20 Dec): the disabled prop on the plan button and this early return read the same function, so
       a change to the rule cannot leave one of the two doors open. */
    const consentInput = {
      planCode,
      isAutoRenewEnabled,
      hasOffer: Boolean(offer),
      consent: autoRenewConsent,
    };

    if (!mayStartAutoRenewCheckout(consentInput)) {
      resetLock();
      toast.error("Please authorize auto-renewal before subscribing.");
      return;
    }

    if (needsAutoRenewConsent(consentInput)) {
      const consentRecord = {
        agreed: true,
        version: "2026-11-autorenew-v1",
        timestamp: new Date().toISOString(),
      };

      try {
        await openRazorpaySubscription({
          planCode: "monthly",
          consent: consentRecord,
          // Fires once the server has created the subscription, so failed order creation is not counted as a started payment.
          onOrderCreated: () => phCapture("payment_started", { plan: "monthly", mode: "subscription" }),
          onFailure: (code: string) => reportCheckoutFailure(code, "monthly", "subscription"),
          // Owner-facing gap, 19 Dec: between "order created" and "paid or failed" nothing was recorded, so an
          // abandoned checkout could not be told apart from a sheet that never rendered. These two say only what they
          // observed - a frame on the page, or no frame within the wait - and the wait is reported with them.
          onSheetVisible: () => phCapture("payment_sheet_visible", { plan: "monthly", mode: "subscription" }),
          onSheetNotVisible: (waitedMs: number) =>
            phCapture("payment_sheet_not_visible", { plan: "monthly", mode: "subscription", waited_ms: waitedMs }),
          redirectTarget: paidDestination,
          onError: (errMsg) => {
            resetLock();
            toast.error(errMsg || "Subscription processing failed. Please try again.");
          },
          onSuccess: () => {
            // payment_completed is the server's (webhook fulfilment, once per charged cycle); see the capture note above.
            resetLock();
          },
          onDismiss: () => {
            // A closed window used to leave no trace at all: the funnel showed an order created and then nothing, which
            // is indistinguishable from a silent failure (18 Dec). Dismissal is its own fact, not a payment_failed.
            phCapture("checkout_dismissed", { plan: "subscription", mode: "subscription", stage: "checkout", source: "pricing" });
            resetLock();
          },
        });
      } catch (err: any) {
        resetLock();
        toast.error(err?.message || "Failed to initiate subscription checkout.");
      }
      return;
    }

    // Never open a checkout for a discount the account cannot be charged at (see resolveOfferForSignedInSession).
    let checkoutOfferId = offer && !promoCode ? offer.offerId || undefined : undefined;
    if (isBillingEnabled && offer && !promoCode && !checkoutOfferId) {
      const resolved = await resolveOfferForSignedInSession();
      if (!resolved.ok) {
        resetLock();
        return;
      }
      checkoutOfferId = resolved.offerId;
    }

    const checkoutUserId = currentUser.id;
    const checkoutGeneration = ownerGenerationRef.current;
    try {
      await handleProCheckout({
        planCode,
        // Fires once the server has created the order, so failed order creation is not counted as a started payment.
        onOrderCreated: () => phCapture("payment_started", { plan: planCode, mode: "one_time" }),
        onFailure: (code: string) => reportCheckoutFailure(code, planCode, "one_time"),
        onSheetVisible: () => phCapture("payment_sheet_visible", { plan: planCode, mode: "one_time" }),
        onSheetNotVisible: (waitedMs: number) =>
          phCapture("payment_sheet_not_visible", { plan: planCode, mode: "one_time", waited_ms: waitedMs }),
        offerId: checkoutOfferId,
        promoCode: promoCode || undefined,
        onOfferRejected: (code) => {
          if (activeUserRef.current !== checkoutUserId || ownerGenerationRef.current !== checkoutGeneration) return;
          // Server rejected the offer at order creation: drop the local offer state.
          setOffer(null);
          setPromoCode(null);
          document.dispatchEvent(new CustomEvent("cm:offer-revoked"));
          resetLock();
          toast.error(
            code === "OFFER_USED"
              ? "Your offer was already used. The regular price applies."
              : code === "PROMO_ORDER_PENDING"
                ? "This code is tied to a payment already in progress. Finish that one, or try again later."
                : code.startsWith("PROMO_")
                  ? "This promo code cannot be applied. The regular price applies."
                  : "Your offer is no longer valid. The regular price applies."
          );
        },
        onPending: (payment) => {
          if (activeUserRef.current !== checkoutUserId || ownerGenerationRef.current !== checkoutGeneration) return;
          setPendingPayment(payment);
          if (pendingKey) try {sessionStorage.setItem(pendingKey, JSON.stringify({orderId:payment.orderId,paymentId:payment.paymentId}))} catch {}
        },
        redirectTarget: paidDestination,
        onError: (errMsg) => {
          if (activeUserRef.current !== checkoutUserId || ownerGenerationRef.current !== checkoutGeneration) return;
          resetLock();
          toast.error(errMsg || "Payment processing failed. Please try again.");
        },
        onSuccess: () => {
          if (activeUserRef.current !== checkoutUserId || ownerGenerationRef.current !== checkoutGeneration) return;
          // payment_completed is the server's (verify/webhook fulfilment, once per order, with $insert_id).
          if (pendingKey) try {sessionStorage.removeItem(pendingKey)} catch {}
          setPendingPayment(null);
          resetLock();
        },
        onDismiss: () => {
          if (activeUserRef.current !== checkoutUserId || ownerGenerationRef.current !== checkoutGeneration) return;
          // Same fact for the one-time plan checkout: the reader closed the payment window without paying. Recorded as
          // its own event so an abandoned checkout stops looking like a failure nobody can see (18 Dec).
          phCapture("checkout_dismissed", { plan: planCode, mode: "one_time", stage: "checkout", source: "pricing" });
          resetLock();
        },
      });
    } catch (err: any) {
      resetLock();
      toast.error(err?.message || "Failed to initiate plan checkout.");
    }
  };

  const paidPlansToDisplay = PAID_PLANS_DISPLAY_ORDER.map(
    (id) => PLANS.find((p) => p.id === id)!
  );

  const faqItems: Array<{ q: string; a: React.ReactNode }> = [
    {
      q: "What do I get?",
      a: "Full access to Career Monke job listings: every verified unindexed remote job, with filters, salary data where the employer publishes it, and direct apply links.",
    },
    {
      q: "Does my plan renew automatically?",
      a: isAutoRenewEnabled ? (
        <>
          The Monthly plan auto-renews at flat {formatPriceINR(PLAN_PRICING.monthly.price_inr)}/month until cancelled. You can cancel anytime from Settings &gt; Billing. Weekly and Quarterly plans are prepaid for a fixed duration and do not auto-renew.
        </>
      ) : (
        <>
          No. Plans are prepaid for a fixed duration and do not auto-renew. You pay once ({PREPAID_PRICE_SUMMARY}) and
          access ends when the period is over unless you choose to buy again.
        </>
      ),
    },
    {
      q: "Can I get a refund?",
      a: (
        <>
          All sales are final. Only a duplicate or failed-but-debited payment is reviewed and refunded. See the{" "}
          <Link href="/refund-policy" className="underline underline-offset-2 hover:text-[#2563EB]">
            Cancellation &amp; Refund Policy
          </Link>
          .
        </>
      ),
    },
    {
      q: "How can I pay?",
      a: "Payments are processed in Indian Rupees through Razorpay, with UPI, NetBanking and cards supported.",
    },
  ];

  const pricingContent = (
    <div data-cm-align="pricing-column" className="w-full max-w-5xl mx-auto px-4 pt-2 md:pt-[13px] pb-8 flex flex-col gap-4 md:gap-12 cm-pricing-font">
      {/* Header */}
      <header className="text-center max-w-2xl mx-auto">
        {/* A way back to the feed without paying (main, 15 Dec). A reader who has just seen the demo and the plans has
            no other exit that does not involve buying: the page carries ?next but nothing followed it, so the one step
            the funnel depends on - coming back to the feed - had no control. Honours ?next when the arrival carried
            one, otherwise the jobs feed. */}
        <div className="mb-2 md:mb-4 text-left">
          <Link
            // Back means the list the reader came from, never the job they tapped: ?next carries that job's path
            // because a confirmed payment returns to it, and honouring it here reopened the detail instead of the
            // feed (owner, 20 Dec 2026). listReturnPath drops the id and keeps the filters.
            href={listReturnPath(returnTo)}
            data-testid="pricing-back-to-jobs"
            // The offer drawer's scrim is fixed inset-0 at z-9000 with pointer-events auto, so it swallowed this link:
            // a full-viewport overlay that does not look like it is doing anything, sitting on a navigation control.
            // Lifting the link above the scrim keeps it reachable while the scrim still blocks everything it exists to
            // block, Buy included - the scrim's geometry is untouched, which is the part that matters.
            className="relative z-[9001] inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] rounded-md"
          >
            <span aria-hidden="true">&larr;</span>
            Back to jobs
          </Link>
        </div>
        <h1 className="text-3xl font-semibold text-[#090E34] dark:text-white tracking-tight leading-tight">
          Plans and pricing
        </h1>
        <p className="mt-2 md:mt-4 text-base text-slate-600 dark:text-slate-400 leading-relaxed">
          <span className="">Full access to jobs you won't find on regular job boards.</span>{" "}
          <span className="hidden whitespace-normal break-words ">
            {isAutoRenewEnabled ? `Flat ${formatPriceINR(PLAN_PRICING.monthly.price_inr)}/mo monthly auto-renew, cancel anytime.` : "One-time payment, no auto-renewal."}
          </span>
        </p>
        {/* The period end the reader already owns, straight from plan-eligibility. Nothing else on this
            page told a paying reader when their access runs out. */}
        {ownedPlanState?.status === "owned" && ownedPlanState.expiresAt && (
          <p
            data-testid="pricing-pro-until"
            className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-sm font-semibold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
          >
            Pro until {formatPlanEnd(ownedPlanState.expiresAt)}
          </p>
        )}
        {ownedPlanState?.status === "error" && (
          <p role="alert" data-testid="pricing-plan-check-failed" className="mt-3 text-sm font-semibold text-amber-700 dark:text-amber-400">
            We couldn&apos;t check which plan you already own. Reload before you buy, so you don&apos;t pay twice for the same plan.
          </p>
        )}
      </header>

      {returnTo && (
        <p
          data-testid="pricing-return-to-job"
          className="md:-mt-6 text-center text-sm text-slate-600 dark:text-slate-400"
        >
          {isJobReturnPath(returnTo)
            ? user
              ? "You came here from a job. Once the payment is confirmed you go straight back to it, unlocked."
              /* Live, 20 Dec 2026: a signed-out reader who tapped a job in the demo got the line above, which
                 promises a return to a job on an account they do not have yet. Say the true route instead: the
                 account comes first, then the payment, then the job. */
              : "You came here from a job. Sign in or create an account first, then the payment unlocks it and takes you back to it."
            : "Once the payment is confirmed you pick up where you left off."}
        </p>
      )}

      {pendingPayment && (
        <PaymentProcessingNotice payment={pendingPayment} onRestart={restartAfterUnconfirmedPayment} />
      )}

      {/* Row 9: an unconfirmed order belongs to the account, not to this tab's sessionStorage. Above the plans,
          so a reader does not scroll past it and pay twice; the same-session notice above already covers the one
          this browser just started. */}
      {!pendingPayment && user?.id && <UnconfirmedOrdersNotice userId={user.id} />}

      {isBillingEnabled && offerNotice && (
        <p role="status" data-testid="pricing-offer-notice" className="md:-mt-6 text-center text-sm text-slate-600 dark:text-slate-400">
          {offerNotice}
        </p>
      )}
      {isBillingEnabled && promoCode && (
        <p className="md:-mt-6 text-center text-sm text-slate-600 dark:text-slate-400">
          Code {promoCode} applied.{" "}
          <button type="button" onClick={removePromo} className="underline font-medium text-[#2563EB]">Remove code</button>
        </p>
      )}
      {isBillingEnabled && !promoCode && (
        <form className="md:-mt-8 mx-auto flex w-full max-w-[520px] flex-nowrap md:flex-wrap items-center justify-center gap-2 text-sm" onSubmit={(e) => { e.preventDefault(); void applyPromo(); }}>
          <label htmlFor="promo-code" className="sr-only md:not-sr-only text-slate-600 dark:text-slate-400">Have a promo code?</label>
          <input id="promo-code" value={promoInput} onChange={(e) => { setPromoInput(e.target.value); if (promoMsg) { setPromoMsg(""); setPromoNeedsSignIn(false); } }} maxLength={24} autoComplete="off" placeholder="Promo code" className="w-full min-w-0 flex-1 md:w-40 md:flex-none rounded-md border border-slate-300 bg-white px-3 py-1.5 text-slate-900 dark:bg-transparent dark:text-white" />
          <button type="submit" disabled={promoBusy || !promoInput.trim()} className="shrink-0 rounded-md border border-slate-300 px-3 py-1.5 font-medium text-slate-800 disabled:opacity-50 dark:text-white">Apply</button>
          {promoMsg && (
            <p role="status" data-testid="pricing-promo-message" className="w-full text-center text-xs text-red-600">
              {promoMsg}
              {promoNeedsSignIn && (
                <>
                  {" "}
                  <Link
                    data-testid="pricing-promo-signin"
                    href={`/login?next=${encodeURIComponent("/pricing")}`}
                    className="font-semibold underline underline-offset-2"
                  >
                    Sign in
                  </Link>
                </>
              )}
            </p>
          )}
        </form>
      )}
      {isBillingEnabled && !promoCode && offerEligible && (
        <p className="md:-mt-3 text-center text-sm text-slate-600 dark:text-slate-400">
          No code?{" "}
          <button
            type="button"
            data-testid="pricing-try-luck"
            onClick={() => document.dispatchEvent(new CustomEvent("cm:try-luck"))}
            className="font-medium text-[#2563EB] underline underline-offset-2"
          >
            Try your luck
          </button>
        </p>
      )}

      {/* Mobile (<md): one radio group picks the plan; only the selected card (and its Buy button) shows.
          md+: the three cards side by side, unchanged. */}
      <fieldset data-testid="mobile-plan-picker" className="md:-mt-8 md:-mb-6 max-w-[520px] mx-auto w-full">
        <legend className="sr-only">Choose a plan</legend>
        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Choose a plan">
          {paidPlansToDisplay.map((plan) => {
            const durationDays = PLAN_PRICING[plan.id].duration_days;
            const discounted = !!offer;
            const tabPrice = discounted ? offerPriceINR(plan.price, offer.offer) : plan.price;
            return (
              <label
                key={plan.id}
                className={cnTokens(
                  "relative rounded-xl border px-2 py-2 flex flex-col items-center justify-center text-center cursor-pointer transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[#2563EB] has-[:focus-visible]:ring-offset-2",
                  selectedPlan === plan.id
                    ? "border-2 border-[#2563EB] bg-[#EFF6FF] px-[7px] py-[7px] text-[#090E34] dark:bg-slate-900 dark:text-white"
                    : "border-[#E2E8F0] bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300"
                )}
              >
                <input
                  type="radio"
                  name="mobile-plan"
                  value={plan.id}
                  checked={selectedPlan === plan.id}
                  onChange={() => setSelectedPlan(plan.id)}
                  className="sr-only"
                />
                {discounted && (
                  <span className="absolute -top-[9px] right-2 rounded-full bg-[#D4F73A] px-[7px] py-1 text-[11px] font-bold leading-none text-[#0B0B0B]">
                    −{offer.offer}%
                  </span>
                )}
                <span className={cnTokens("text-sm leading-[normal] font-semibold", selectedPlan === plan.id ? "text-[#090E34] dark:text-white" : "text-[#334155] dark:text-slate-300")}>{plan.name}</span>
                <span className="text-[13px] leading-[normal] font-semibold text-[#090E34] dark:text-white">
                  {perDayINR(tabPrice, durationDays)}/day
                </span>
                <span className="text-xs leading-[normal] text-[#64748B] dark:text-slate-400">
                  {discounted ? (
                    <>
                      <s>{formatPriceINR(plan.price)}</s> {formatPriceINR(tabPrice)}
                    </>
                  ) : (
                    <>{formatPriceINR(tabPrice)}{MOBILE_PLAN_DISPLAY[plan.id].short}</>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <section aria-label="Plans" className="grid grid-cols-1 gap-5 items-stretch min-[0px]:max-w-[520px] min-[0px]:mx-auto min-[0px]:w-full">
        {paidPlansToDisplay.map((plan) => {
          const isPopular = plan.id === "monthly";
          const durationDays = PLAN_PRICING[plan.id].duration_days;
          const planRank = (OWNED_PLAN_RANK as Record<string, number>)[plan.id] ?? 0;
          const ownedRank = ownedPlan ? OWNED_PLAN_RANK[ownedPlan] : 0;
          /* Plan-lock UI (owner decision 4 Dec): owned or lower plans disabled, higher plans show "Upgrade".
             One decision drives both the card's badge and its button, so the two cannot disagree. Live walk, 18 Dec, on
             a Pro account: the header read "Pro until 17 Jan 2027" while all three cards still offered a live-looking
             "Buy ..." - including the plan the reader was already on - and no card said which plan that was. */
          const planState: "buy" | "current" | "lower" | "upgrade" =
            ownedRank <= 0 ? "buy" : planRank === ownedRank ? "current" : planRank < ownedRank ? "lower" : "upgrade";
          const planLocked = planState === "current" || planState === "lower";
          const planUpgrade = planState === "upgrade";

          return (
            <article
              key={plan.id}
              data-plan-card={plan.id}
              className={cnTokens(
                "flex flex-col rounded-2xl p-6 bg-white dark:bg-slate-950 min-w-0",
                selectedPlan !== plan.id && "min-[0px]:hidden",
                isPopular
                  ? "border-2 border-[#2563EB] shadow-lg shadow-blue-600/10 min-[0px]:border-[#D4F73A] min-[0px]:shadow-[0_10px_30px_rgba(140,170,0,0.18)]"
                  : "border border-slate-200 dark:border-slate-800 min-[0px]:border-2 min-[0px]:border-[#2563EB]"
              )}
            >
              {isPopular && (
                <div className=" -mx-6 -mt-6 mb-5 md:mb-3 bg-[#D4F73A] px-3 py-[9px] text-center text-[13px] font-bold uppercase tracking-[0.05em] text-[#0B0B0B]">
                  ❤️ Recommended for you
                </div>
              )}
              <div className="hidden items-center justify-between gap-2 min-h-[28px] min-[0px]:min-h-0">
                <h2 className="text-xl min-[0px]:leading-[normal] font-semibold text-[#090E34] dark:text-white">{plan.name}</h2>
                {planState === "current" && (
                  <span
                    data-testid="pricing-current-plan"
                    className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300"
                  >
                    Your current plan
                  </span>
                )}
                {isPopular && (
                  <span className="hidden inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-[#2563EB] text-white">
                    Most popular
                  </span>
                )}
              </div>

              {/* Mobile (<md): owner's per-day framing. The discount shown here is display only; checkout charges the configured price. */}
              {(() => {
                const discounted = !!offer;
                const shownPrice = discounted ? offerPriceINR(plan.price, offer.offer) : plan.price;
                return (
                  <div className={cnTokens(" mt-4", !discounted && "hidden")}>
                    <div className="text-[17px] leading-[normal] text-[#090E34] dark:text-white pb-[14px] border-b border-[#E2E8F0] dark:border-slate-800">
                      {discounted && <s className="text-[#64748B] mr-1">{formatPriceINR(plan.price)}</s>}
                      <b className="font-semibold">{formatPriceINR(shownPrice)}</b>{" "}
                      <span className="text-sm text-[#64748B] dark:text-slate-400">
                        {discounted ? MOBILE_PLAN_DISPLAY[plan.id].first : `${MOBILE_PLAN_DISPLAY[plan.id].unit} \u00B7 ${MOBILE_PLAN_DISPLAY[plan.id].billed}`}
                      </span>
                    </div>
                    <div className="mt-[14px] flex items-baseline gap-2.5 flex-wrap">
                      <strong className="text-[44px] leading-none font-bold tracking-[-0.02em] text-[#090E34] dark:text-white whitespace-nowrap">
                        {perDayINR(shownPrice, durationDays)}
                        <span className="text-base font-medium tracking-normal text-[#64748B] dark:text-slate-400 ml-1">/day</span>
                      </strong>
                      {discounted && <s className="text-[15px] text-[#64748B]">{perDayINR(plan.price, durationDays)}/day</s>}
                    </div>
                    {discounted && (
                      <p className="mt-1 text-sm leading-[normal] text-[#64748B] dark:text-slate-400">
                        <span className="text-[#2563EB] font-semibold">{offer.offer}% off applied</span>
                        {` \u00B7 then ${formatPriceINR(plan.price)}${MOBILE_PLAN_DISPLAY[plan.id].renew}`}
                      </p>
                    )}
                  </div>
                );
              })()}

              <div className="hidden mt-6 flex items-baseline gap-2">
                <span className="text-4xl font-semibold text-[#090E34] dark:text-white tracking-tight">
                  {formatPriceINR(plan.price)}
                </span>
                <span className="text-sm text-slate-500 dark:text-slate-400">
                  {isPopular && isAutoRenewEnabled ? "/month" : "one-time"}
                </span>
              </div>
              <p className="hidden mt-1 text-sm text-slate-500 dark:text-slate-400">
                {isPopular && isAutoRenewEnabled ? "Auto-renews monthly" : `${durationDays} days access`}
              </p>

              <ul className="mt-[23px] md:mt-3 space-y-3 md:space-y-2 text-sm min-[0px]:text-[#334155] text-slate-700 dark:text-slate-300 flex-1">
                {JOB_LISTING_FEATURES.map((feature) => (
                  <li key={feature} className="flex items-start gap-2.5 min-[0px]:gap-3">
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 16 20"
                      className=" h-5 w-4 shrink-0 text-[#2563EB]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                    >
                      <path d="M2 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      className="hidden mt-0.5 h-4 w-4 shrink-0 text-[#2563EB]"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.25"
                    >
                      <path d="M4 10.5l4 4 8-9" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    <span className="min-w-0">{feature}</span>
                  </li>
                ))}
              </ul>

              <div className="mt-7 md:mt-4">
                {isPopular && isAutoRenewEnabled && isBillingEnabled && !offer && (
                  <div className="mb-4">
                    <label className="flex items-start gap-2 text-xs text-slate-600 dark:text-slate-400 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        data-testid="autorenew-consent-checkbox"
                        aria-label="Authorize monthly auto-renewal"
                        checked={autoRenewConsent}
                        onChange={(e) => setAutoRenewConsent(e.target.checked)}
                        className="mt-0.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                      />
                      <span>
                        I authorize Career Monke to charge {formatPriceINR(PLAN_PRICING.monthly.price_inr)}/month until cancelled. I can cancel anytime from Settings.
                      </span>
                    </label>
                  </div>
                )}
                {isBillingEnabled ? (
                  <button
                    type="button"
                    data-plan-code={plan.id}
                    disabled={
                      isCheckoutLocked ||
                      planLocked ||
                      !mayStartAutoRenewCheckout({
                        planCode: plan.id,
                        isAutoRenewEnabled,
                        hasOffer: Boolean(offer),
                        consent: autoRenewConsent,
                      })
                    }
                    onClick={() => handleBuyPlan(plan.id)}
                    className={cnTokens(
                      "w-full min-h-[48px] rounded-xl font-semibold text-sm flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:opacity-60 cursor-pointer disabled:cursor-not-allowed min-[0px]:bg-[#2563EB] min-[0px]:text-white min-[0px]:hover:bg-[#1D4ED8] min-[0px]:dark:bg-[#2563EB] min-[0px]:dark:text-white",
                      isPopular
                        ? "bg-[#2563EB] text-white hover:bg-[#1D4ED8]"
                        : "bg-[#090E34] text-white hover:bg-slate-800 dark:bg-white dark:text-[#090E34] dark:hover:bg-slate-200"
                    )}
                  >
                    {loadingCheckout === plan.id ? (
                      "Opening checkout..."
                    ) : planState === "current" ? (
                      "Your current plan"
                    ) : planState === "lower" ? (
                      "Included in your plan"
                    ) : offer && !planUpgrade ? (
                      `Buy ${plan.name} \u00B7 ${formatPriceINR(offerPriceINR(plan.price, offer.offer))}`
                    ) : planUpgrade ? (
                      "Upgrade"
                    ) : (
                      <>Buy {plan.name}</>
                    )}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled
                      aria-disabled="true"
                      className="w-full min-h-[48px] rounded-xl font-semibold text-sm flex items-center justify-center cursor-not-allowed bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    >
                      Upgrade
                    </button>
                    <p className="mt-2 text-center text-xs text-slate-500 dark:text-slate-400">
                      Payments are currently unavailable.
                    </p>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </section>

      {/* Owner's pricing HTML (5 Dec): proof line under the plan card, mobile framing. */}
      <p className=" max-w-[520px] mx-auto w-full mt-[18px] px-1 flex items-start gap-2.5 text-[15px] leading-[22px] font-medium text-[#090E34] dark:text-white">
        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-[22px] w-[22px] shrink-0 text-[#2540E8]" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="6" />
          <circle cx="12" cy="12" r="2" />
        </svg>
        <span>It takes 98% of our users 3 months to find their dream job</span>
      </p>

      {/* FAQ */}
      <section aria-labelledby="pricing-faq-heading" className="w-full max-w-3xl min-[0px]:max-w-[520px] mx-auto">
        <h2 id="pricing-faq-heading" className="text-xl min-[0px]:leading-[normal] font-semibold text-[#090E34] dark:text-white text-center min-[0px]:text-left">
          Frequently asked questions
        </h2>
        <div className="mt-8 min-[0px]:mt-2 divide-y divide-slate-200 dark:divide-slate-800 border-y min-[0px]:border-t-0 border-slate-200 dark:border-slate-800">
          {faqItems.map((item) => (
            <details key={item.q} className="group py-5 min-[0px]:py-4">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-sm min-[0px]:leading-[normal] font-medium text-[#0F172A] dark:text-white [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">{item.q}</span>
                <span aria-hidden="true" className="shrink-0 text-[#64748B] transition-transform group-open:rotate-45 text-sm min-[0px]:leading-[normal] ">
                  +
                </span>
              </summary>
              <div className="mt-3 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{item.a}</div>
            </details>
          ))}
        </div>
      </section>

      {/* Final-sale note and policy links */}
      <div className="w-full max-w-3xl min-[0px]:max-w-[520px] mx-auto text-center space-y-3 min-[0px]:space-y-0 text-xs leading-[18px] text-[#64748B] dark:text-slate-400">
        <p className="font-semibold min-[0px]:font-bold text-[13px] min-[0px]:text-[#0F172A] text-[#090E34] dark:text-white min-[0px]:mb-2">
          All sales final · no refunds. See the{" "}
          <Link href="/refund-policy" className="underline underline-offset-2 hover:text-[#2563EB]">
            Cancellation &amp; Refund Policy
          </Link>
          .
        </p>
        <p className="hidden">
          {isAutoRenewEnabled
            ? `Monthly plan auto-renews at flat ${formatPriceINR(PLAN_PRICING.monthly.price_inr)}/month until cancelled. Weekly and Quarterly plans are prepaid for a fixed duration.`
            : `Plans are prepaid for a fixed duration and do not auto-renew. (${PREPAID_PRICE_SUMMARY}). Access ends automatically when the plan period expires.`}
        </p>
        <p className="">Payments in INR via Razorpay: UPI, NetBanking and cards.</p>
        <nav aria-label="Policies" className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 min-[0px]:gap-y-1 min-[0px]:mt-3 min-[0px]:text-[#2563EB]">
          {policyLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="hover:text-[#2563EB] dark:hover:text-blue-400 underline min-[0px]:no-underline underline-offset-2 transition-colors"
            >
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </div>
  );

  return (
    // Replay text masking: /pricing is public marketing plus checkout, with no personal text of the visitor's on it
    // (the paywall's email line masks itself). Opting out keeps plan names, prices and buttons readable.
    <LoggedInAppShell pageLabel="PRICING" user={user} isPro={isPro} hasOwnPageHeading maskContent={false}>
      <BreadcrumbJsonLd trail={[{ name: "Home", path: "/" }, { name: "Pricing", path: "/pricing" }]} />
      {pricingContent}
      <PricingOffer authReady={authReady} accessToken={accessToken} ownsPlan={ownedPlanState?.status === "owned"} />
    </LoggedInAppShell>
  );
}
