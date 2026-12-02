"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { initPostHog, phCapture, phIdentify, phReset } from "@/lib/analytics/posthog";
import { createClient } from "@/lib/supabase/client";

/** A SIGNED_IN within this window of the account's creation is a fresh signup, not a login. */
const SIGNUP_WINDOW_MS = 10 * 60 * 1000;

/**
 * Consent-gated PostHog wiring for the whole app. Initializes lazily once consent exists (or as
 * soon as it is granted), captures one pageview per app-router route change, and mirrors the
 * Supabase session: identify by user id plus a login/signup_completed event on sign-in, reset on
 * sign-out. Renders nothing; no layout or UI effect.
 */
export default function PostHogProvider() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [ready, setReady] = useState(false);
  const lastPageviewRef = useRef<string>("");

  // Init on mount when consent already exists, or immediately when it is granted.
  useEffect(() => {
    let cancelled = false;
    const boot = async () => {
      const client = await initPostHog();
      if (!cancelled && client) setReady(true);
    };
    void boot();
    const onConsent = () => void boot();
    window.addEventListener(COOKIE_CONSENT_EVENT, onConsent);
    return () => {
      cancelled = true;
      window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent);
    };
  }, []);

  // Manual pageview per route change (autocapture of clicks is handled by the library itself).
  useEffect(() => {
    if (!pathname) return;
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;
    const query = searchParams?.toString();
    const url = query ? `${pathname}?${query}` : pathname;
    // Before init lands nothing is recorded or sent; the ready flip re-runs this effect and the
    // current route's pageview goes out then. Routes churned through pre-consent are not backfilled.
    if (!ready) return;
    if (lastPageviewRef.current === url) return;
    lastPageviewRef.current = url;
    phCapture("$pageview", { $current_url: window.location.origin + url });
  }, [pathname, searchParams, ready]);

  // Session mirror: identify on sign-in (login vs fresh signup), reset on sign-out.
  useEffect(() => {
    let subscription: { unsubscribe: () => void } | null = null;
    try {
      const supabase = createClient();
      const { data } = supabase.auth.onAuthStateChange((event: string, session: any) => {
        try {
          if (event === "SIGNED_IN" && session?.user?.id) {
            phIdentify(session.user.id);
            const createdAt = Date.parse((session.user as { created_at?: string }).created_at || "");
            const isFreshSignup = Number.isFinite(createdAt) && Date.now() - createdAt < SIGNUP_WINDOW_MS;
            phCapture(isFreshSignup ? "signup_completed" : "login");
          } else if (event === "SIGNED_OUT") {
            phReset();
          }
        } catch {
          // fail-open
        }
      });
      subscription = data?.subscription ?? null;
    } catch {
      // fail-open
    }
    return () => subscription?.unsubscribe();
  }, []);

  return null;
}
