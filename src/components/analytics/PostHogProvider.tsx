"use client";

import { createElement, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import {
  afterLoadAndIdle,
  initPostHog,
  internalSessionIsInternal,
  internalTrafficProperties,
  phCapture,
  phIdentify,
  phReset,
} from "@/lib/analytics/posthog";
import { createClient } from "@/lib/supabase/client";
import { claimSignIn } from "@/lib/analytics/signInOnce";
import { captureAttribution, getAttribution } from "@/lib/analytics/utm";
import { endSession, startOrContinueSession } from "@/lib/analytics/session";
import { referrerDomain, track } from "@/lib/analytics/taxonomy";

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

    // First-touch campaign attribution for this session. PostHog's own $referring_domain comes from
    // document.referrer, but $utm_* stay null unless they are sent, which left every pageview with no
    // channel. Sent here as event properties on the pageview so the channel is attached where it happened.
    captureAttribution(pathname);
    const attribution = getAttribution();
    const pageviewProps: Record<string, unknown> = { $current_url: window.location.origin + url };
    if (attribution?.utmSource) pageviewProps.$utm_source = attribution.utmSource;
    if (attribution?.utmMedium) pageviewProps.$utm_medium = attribution.utmMedium;
    if (attribution?.utmCampaign) pageviewProps.$utm_campaign = attribution.utmCampaign;
    if (attribution?.utmTerm) pageviewProps.$utm_term = attribution.utmTerm;
    if (attribution?.utmContent) pageviewProps.$utm_content = attribution.utmContent;
    pageviewProps.$referring_domain = referrerDomain(document.referrer);
    phCapture("$pageview", pageviewProps);

    // Session lifecycle: one session_started per session, and a return_visit when the browser came back
    // on a later day. Both are read from a small local record (see session.ts); neither waits on the network.
    try {
      const session = startOrContinueSession(window.localStorage, Date.now(), pathname);
      if (session.isNewSession) {
        track("session_started", {
          session_count: session.sessionCount,
          is_returning: session.isReturning,
          landing_path: pathname,
        });
        if (session.daysSinceLastVisit !== null && session.daysSinceLastVisit >= 1) {
          track("return_visit", {
            days_since_last_visit: session.daysSinceLastVisit,
            session_count: session.sessionCount,
          });
        }
        // The landing event exists to answer "what brought them", so it only fires when there is an
        // answer: a campaign parameter or an external referrer. A direct visit is already visible as a
        // session with a $direct referring domain.
        const hasCampaign = Boolean(attribution && (attribution.utmSource || attribution.utmMedium || attribution.utmCampaign));
        const externalReferrer = pageviewProps.$referring_domain !== "$direct";
        if (hasCampaign || externalReferrer) {
          track("landing_viewed", {
            landing_path: pathname,
            referrer_domain: pageviewProps.$referring_domain as string,
            utm_source: attribution?.utmSource,
            utm_medium: attribution?.utmMedium,
            utm_campaign: attribution?.utmCampaign,
            utm_term: attribution?.utmTerm,
            utm_content: attribution?.utmContent,
            is_returning: session.isReturning,
          });
        }
      }
    } catch {
      // session bookkeeping is best-effort
    }
  }, [pathname, ready]);

  // Session end: the last chance to report a duration and a page count. pagehide is the reliable one on
  // mobile (visibilitychange alone can fire for a tab switch that comes back), so the first of the two
  // sends it and the second is ignored.
  useEffect(() => {
    let sent = false;
    const finish = () => {
      if (sent) return;
      sent = true;
      try {
        const ended = endSession(window.localStorage, Date.now());
        if (ended) {
          track("session_ended", {
            duration_ms: ended.duration_ms,
            page_count: ended.page_count,
            last_path: window.location.pathname,
          });
        }
      } catch {
        // best-effort
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") finish();
    };
    window.addEventListener("pagehide", finish);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", finish);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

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
            // Identify stays id-only: the address never leaves this app (posthog.ts documents why, and
            // postHogProvider.test.tsx pins it). Internal accounts are recognised through the boolean marker
            // below instead, which is what the project's cohort leg reads.
            const provider = session.user.app_metadata?.provider;
            const method = typeof provider === "string" ? provider : undefined;
            try {
              phIdentify(userId);
              if (kind === "signup") track("signup_completed", { method });
              else if (kind === "login") track("login", { method });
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
            track("logout");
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
