"use client";

import { createElement, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import {
  afterLoadAndIdle,
  initPostHog,
  internalSessionIsInternal,
  internalTrafficProperties,
  phCampaignProperties,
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
    phCapture("$pageview", {
      $current_url: window.location.origin + url,
      // Carried explicitly as well as through the registered super properties: a pageview is the
      // event a campaign report is filtered on, and this makes it correct even for the pageview
      // that fires before registration has landed.
      ...phCampaignProperties(),
    });
  }, [pathname, ready]);

  // Session mirror: identify on sign-in (login vs fresh signup), reset on sign-out.
  useEffect(() => {
    let subscription: { unsubscribe: () => void } | null = null;
    try {
      const supabase = createClient();
      const { data } = supabase.auth.onAuthStateChange((event: string, session: any) => {
        try {
          if ((event === "SIGNED_IN" || event === "INITIAL_SESSION") && session?.user?.id) {
            const userId = session.user.id;
            const email = session.user.email;
            // supabase-js re-fires SIGNED_IN on refocus/session recovery: claim the sign-in synchronously,
            // so two events in the same tick cannot both record one sign-in. INITIAL_SESSION is a page
            // load with a session already in hand, not a sign-in, so it never claims one.
            const kind = event === "SIGNED_IN" ? claimSignIn("posthog", session.user) : null;
            // Identify and the sign-in event must never depend on the digest below. A rejected or hung
            // crypto.subtle call used to swallow both, which silently dropped analytics for exactly the
            // customers we care about. Identify first with what we have, unconditionally.
            try {
              phIdentify(userId);
              if (kind) phCapture(kind === "signup" ? "signup_completed" : "login");
            } catch {
              // fail-open
            }
            // The internal marker is additive: it rides a second identify when the digest resolves, and a
            // failure here costs only the marker. The address is judged locally and never sent.
            void internalTrafficProperties(email)
              .then(async (props) => {
                if (Object.keys(props).length > 0) {
                  phIdentify(userId, props);
                  return;
                }
                // Not an address the browser can settle on its own: the rest of the list is server-side only, so
                // ask it. Fail-open - a false or failed answer just means no marker.
                if (await internalSessionIsInternal()) phIdentify(userId, { $internal_or_test_user: true });
              })
              .catch(() => {
                // fail-open: no marker, everything above already happened
              });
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
