"use client";

import { createElement, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { captureAttribution, getAttribution } from "@/lib/analytics/utm";
import {
  afterLoadAndIdle,
  analyticsAllowed,
  initPostHog,
  internalSessionIsInternal,
  internalTrafficProperties,
  phCapture,
  phIdentify,
  phStopSessionRecording,
  phRegister,
  phReset,
} from "@/lib/analytics/posthog";
import { createClient } from "@/lib/supabase/client";
import { claimNewSignup, claimSignIn } from "@/lib/analytics/signInOnce";
import { isMetaPixelConsented, metaTrackSignup } from "@/lib/analytics/metaPixel";

/**
 * Consent-gated PostHog wiring for the whole app. The root layout mounts only this shell: it
 * renders null and, after window load + idle, mounts the inner provider that owns init,
 * pageviews and the session mirror. Nothing is awaited in the root layout, nothing renders
 * above the fold, and no useSearchParams hook is used, so static prerendering, hydration and
 * LCP are unaffected (query strings are read from window.location after mount).
 */
/**
 * The dedupe key for a signup, and for a login.
 *
 * PostHog collapses events that carry the same $insert_id, which is the only place the count can be made right: the
 * browser-side claim is per device and dies with localStorage, so an account created on a phone with storage blocked
 * fired one event per page load. A signup is one per account; a login is one per sign-in, and last_sign_in_at is what
 * moves between them.
 */
function signupEventKey(userId: string): string {
  return `signup:${userId}`;
}

function loginEventKey(userId: string, lastSignInAt?: string | null): string {
  return `login:${userId}:${lastSignInAt ?? ""}`;
}

/**
 * The browser's effective connection type, when it exposes one.
 *
 * Owner, 18 Dec 2026: "was it our fault or their connection" could not be answered because nothing recorded the
 * network. Safari does not implement navigator.connection, so this is optional by design and never breaks the event.
 */
export function effectiveConnectionType(): string | null {
  try {
    const conn = (navigator as unknown as { connection?: { effectiveType?: unknown } }).connection;
    const type = conn?.effectiveType;
    return typeof type === "string" && type.trim() ? type.trim() : null;
  } catch {
    return null;
  }
}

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
  // One app_ready per page load, not per route change: a route change is a pageview, not a new load.
  const readySentRef = useRef(false);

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

  // Campaign attribution for the whole session, registered before any pageview: the UTM the visitor arrived
  // with becomes a super property, so it rides the session's first $pageview (the ad click itself) and every
  // later event, including when posthog-js's own URL parse would miss it (a redirect folded the query into
  // returnTo=, or the visitor moved on before init). Declared above the pageview effect on purpose: effects run
  // in declaration order, and register must land first.
  useEffect(() => {
    if (!ready) return;
    captureAttribution(window.location.pathname);
    const a = getAttribution();
    if (!a) return;
    const props: Record<string, string> = {};
    if (a.utmSource) props.utm_source = a.utmSource;
    if (a.utmMedium) props.utm_medium = a.utmMedium;
    if (a.utmCampaign) props.utm_campaign = a.utmCampaign;
    if (a.utmTerm) props.utm_term = a.utmTerm;
    if (a.utmContent) props.utm_content = a.utmContent;
    if (Object.keys(props).length > 0) phRegister(props);
  }, [ready]);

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
    const connection = effectiveConnectionType();
    phCapture("$pageview", {
      $current_url: window.location.origin + url,
      // The route on its own, so a funnel that filters by path cannot read zero while the URL carries a query. PostHog
      // derives this from $current_url for the pageviews its own SDK sends; a manually captured one is not guaranteed
      // that treatment, and a missing property is indistinguishable from a page nobody visited (18 Dec).
      $pathname: pathname,
      // Absent on Safari; a missing property means "not exposed", not "unknown network".
      ...(connection ? { connection_type: connection } : {}),
    });
  }, [pathname, ready]);

  // Readiness (owner, 18 Dec 2026): the funnel can see a pageview and then nothing, which is the same row whether the
  // page never rendered or the visitor bounced in three seconds. One app_ready per page load, sent after the route has
  // painted rather than on mount, makes "no app_ready" mean "this page never became interactive". The route is a
  // property so one event answers the question for every page.
  useEffect(() => {
    if (!ready || !pathname) return;
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;
    if (readySentRef.current) return;
    // Marked sent only when the event actually goes out. Marking it here instead made an interrupted attempt poison the
    // count: a route change inside the two-frame window cancelled the frames but left the flag set, so that page load
    // read as "never became interactive" when it had (18 Dec).
    const fire = () => {
      if (readySentRef.current) return;
      readySentRef.current = true;
      phCapture("app_ready", { route: pathname });
    };
    // After paint: two frames is enough for hydration to have run on this route. Both handles are cancelled on
    // teardown, so a route change before the frames land cannot send a readiness event for a page nobody is on.
    let first = 0;
    let second = 0;
    if (typeof requestAnimationFrame === "function") {
      first = requestAnimationFrame(() => {
        second = requestAnimationFrame(fire);
      });
    } else {
      fire();
    }
    return () => {
      if (first) cancelAnimationFrame(first);
      if (second) cancelAnimationFrame(second);
    };
  }, [ready, pathname]);

  // A signup whose SIGNED_IN moment passed before anything could send it. The OAuth callback exchanges the code
  // and replaces the route with /onboarding inside a second, while PostHog only initializes after load + idle, so
  // by the time tracking is live the sign-in event is gone. The first page load that can actually track claims
  // the new account here instead: once per user per browser, and never as a login. Declared after the pageview
  // effect so the attribution super properties and the session's first $pageview are already out.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void (async () => {
      try {
        const supabase = createClient();
        const { data } = await supabase.auth.getSession();
        const user = data?.session?.user;
        if (cancelled || !user?.id) return;
        // Meta pixel (30 Dec 2026): the signup conversion, gated like every other sink - metaTrackSignup sends
        // nothing before the cookie notice is accepted. So the claim is taken only when it can actually be sent:
        // a claim spent on a moment the pixel could not record is a signup lost for good, exactly the rule the
        // PostHog claim below follows. Its own namespace, so the two sinks never spend each other's dedupe.
        if (isMetaPixelConsented() && claimNewSignup("meta", user) === "signup") metaTrackSignup(user.id);
        if (!analyticsAllowed()) return;
        if (claimNewSignup("posthog", user) !== "signup") return;
        phIdentify(user.id);
        // One $insert_id per account, so PostHog counts this once however many page loads fire it (18 Dec). The claim
        // above is per browser and depends on localStorage; where storage is blocked - private mode, an in-app webview
        // from an ad, a browser with third-party storage off - every load inside the two-minute signup window fired
        // again, which is how one person produced 21 signup_completed events in 1.5 seconds across four routes. The
        // dedupe belongs on the server that counts, not only in the browser that sends.
        phCapture("signup_completed", { $insert_id: signupEventKey(user.id) });
      } catch {
        // fail-open: a missing session or a storage error is not a reason to break the page
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready]);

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
            // Claim only when the event can really be sent: a claim spent on a moment PostHog could not record
            // (no consent yet, library not initialized) is a signup or login lost for good.
            // Meta pixel: same detection, its own claim, and the same rule as PostHog - claim only when the pixel
            // can send, because a claim spent before consent is a signup lost for good (see the catch-up effect).
            if (
              event === "SIGNED_IN" &&
              isMetaPixelConsented() &&
              claimSignIn("meta", session.user) === "signup"
            ) {
              metaTrackSignup(session.user.id);
            }
            const kind =
              event === "SIGNED_IN" && analyticsAllowed() ? claimSignIn("posthog", session.user) : null;
            // Identify and the sign-in event must never depend on the digest below. A rejected or hung
            // crypto.subtle call used to swallow both, which silently dropped analytics for exactly the
            // customers we care about. Identify first with what we have, unconditionally.
            try {
              phIdentify(userId);
              // Same dedupe as the catch-up above: a signup is one per account, and a login is one per sign-in
              // (last_sign_in_at moves on the next real sign-in, so the next one is a new event).
              if (kind === "signup") phCapture("signup_completed", { $insert_id: signupEventKey(userId) });
              else if (kind === "login") phCapture("login", { $insert_id: loginEventKey(userId, session.user.last_sign_in_at) });
            } catch {
              // fail-open
            }
            // The internal marker is additive: it rides a second identify when the digest resolves, and a
            // failure here costs only the marker. The address is judged locally and never sent.
            void internalTrafficProperties(email)
              .then(async (props) => {
                if (Object.keys(props).length > 0) {
                  phIdentify(userId, props);
                  // One of ours: stop the recording that started before we knew who this was.
                  phStopSessionRecording();
                  return;
                }
                // Not an address the browser can settle on its own: the rest of the list is server-side only, so
                // ask it. Fail-open - a false or failed answer just means no marker.
                if (await internalSessionIsInternal()) {
                  phIdentify(userId, { $internal_or_test_user: true });
                  phStopSessionRecording();
                }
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
