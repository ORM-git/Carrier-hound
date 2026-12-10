"use client";

import { createElement, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import {
  afterLoadAndIdle,
  initPostHog,
  internalTrafficProperties,
  phCapture,
  phIdentify,
  phReset,
} from "@/lib/analytics/posthog";
import { createClient } from "@/lib/supabase/client";
import { claimSignIn } from "@/lib/analytics/signInOnce";

/**
 * Consent-gated PostHog wiring for the whole app. The root layout mounts only this shell: it
 * renders null and, after window load + idle, mounts the inner provider that owns init,
 * pageviews and the session mirror. Nothing is awaited in the root layout, nothing renders
 * above the fold, and no useSearchParams hook is used, so static prerendering, hydration and
 * LCP are unaffected (query strings are read from window.location after mount).
 */
export default function PostHogProvider() {
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void afterLoadAndIdle().then(() => {
      if (!cancelled) setMounted(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!mounted) return null;
  // createElement, not JSX: this file intentionally mounts nothing during SSR/hydration and the
  // repo's vitest transform is classic-runtime.
  return createElement(PostHogProviderInner);
}

function PostHogProviderInner() {
  const pathname = usePathname();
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

  // Manual pageview per app-router route change (autocapture of clicks is handled by the
  // library itself). Query string comes from window.location, not useSearchParams, so the
  // layout keeps static prerendering; query-only URL churn (filters, hash) is not a pageview.
  useEffect(() => {
    if (!pathname) return;
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;
    const query = window.location.search.replace(/^\?/, "");
    const url = query ? `${pathname}?${query}` : pathname;
    // Before init lands nothing is recorded or sent; the ready flip re-runs this effect and the
    // current route's pageview goes out then. Routes churned through pre-consent are not backfilled.
    if (!ready) return;
    if (lastPageviewRef.current === url) return;
    lastPageviewRef.current = url;
    phCapture("$pageview", { $current_url: window.location.origin + url });
  }, [pathname, ready]);

  // Session mirror: identify on sign-in (login vs fresh signup), reset on sign-out.
  useEffect(() => {
    let subscription: { unsubscribe: () => void } | null = null;
    try {
      const supabase = createClient();
      const { data } = supabase.auth.onAuthStateChange((event: string, session: any) => {
        try {
          if (event === "SIGNED_IN" && session?.user?.id) {
            // Owner, 10 Dec: mark our own accounts at identify, so PostHog can exclude internal traffic.
            // The address is judged here and never sent; only the boolean property goes. Everyone else's
            // identify call stays exactly as it was, with no properties argument at all. The address check
            // is a SHA-256 digest (async), so identify and the sign-in event both run inside it, in order.
            const userId = session.user.id;
            const email = session.user.email;
            // supabase-js re-fires SIGNED_IN on refocus/session recovery: claim the sign-in synchronously,
            // so two events in the same tick cannot both record one sign-in, then record it below.
            const kind = claimSignIn("posthog", session.user);
            void (async () => {
              try {
                const internal = await internalTrafficProperties(email);
                if (Object.keys(internal).length > 0) phIdentify(userId, internal);
                else phIdentify(userId);
                if (kind) phCapture(kind === "signup" ? "signup_completed" : "login");
              } catch {
                // fail-open
              }
            })();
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
