"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";
import { captureAttribution } from "@/lib/analytics/utm";
import { readClientSession } from "@/lib/analytics/trackAuth";
import {
  FEED_PAINT_FALLBACK_MS,
  FIRST_FEED_CARD_EVENT,
  isFeedRoute,
  isFirstFeedCardPainted,
} from "@/lib/analytics/feedPaint";

/**
 * Lightweight, non-blocking, fire-and-forget page view tracker.
 * Gated strictly behind user consent (cm_cookie_notice).
 * Zero external libraries, zero layout shift, fail-safe.
 */
export default function PageViewTracker() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const lastTracked = useRef<string>("");

  useEffect(() => {
    if (!pathname) return;
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;

    const queryString = searchParams?.toString();
    const fullPath = queryString ? `${pathname}?${queryString}` : pathname;

    if (lastTracked.current === fullPath) return;
    lastTracked.current = fullPath;

    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("careermonke_route_changed"));
    }

    const track = () => {
      try {
        if (typeof window !== "undefined") {
          if (!readCookieConsent()) {
            // Strictly gate pageview analytics behind user consent
            return;
          }
          // First-touch UTM / referrer capture (sessionStorage only, nothing
          // leaves the device; consumed by future attribution-aware payloads).
          captureAttribution(pathname);
        }

        const session = typeof window !== "undefined" ? readClientSession() : null;
        const userId = session?.userId ?? null;

        const payload = {
          path: fullPath,
          referrer: typeof document !== "undefined" ? document.referrer : null,
          userId,
        };

        const bodyString = JSON.stringify(payload);

        // Logged-in views send the session token (the server derives user_id from it); anonymous views keep the beacon.
        if (!session?.accessToken && typeof navigator !== "undefined" && navigator.sendBeacon) {
          const blob = new Blob([bodyString], { type: "application/json" });
          if (navigator.sendBeacon("/api/track", blob)) return;
        }

        fetch("/api/track", {
          method: "POST",
          headers: session?.accessToken
            ? { "Content-Type": "application/json", Authorization: `Bearer ${session.accessToken}` }
            : { "Content-Type": "application/json" },
          body: bodyString,
          keepalive: true,
        }).catch(() => {});
      } catch (_) {
        // Fail silently
      }
    };

    let cancelled = false;
    let idleId: number | null = null;
    let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;
    let gateTimeout: ReturnType<typeof setTimeout> | null = null;

    const scheduleTrack = () => {
      if (cancelled) return;
      if ("requestIdleCallback" in window) {
        idleId = (window as any).requestIdleCallback(() => {
          if (!cancelled) track();
        }, { timeout: 1500 });
      } else {
        fallbackTimeout = setTimeout(() => {
          if (!cancelled) track();
        }, 100);
      }
    };
    const onFirstCard = () => scheduleTrack();

    // On the feed the page view waits for the first card to paint instead of competing with the
    // requests that produce it (see lib/analytics/feedPaint.ts). Everywhere else it is unchanged.
    if (typeof window !== "undefined") {
      if (isFeedRoute(pathname) && !isFirstFeedCardPainted()) {
        window.addEventListener(FIRST_FEED_CARD_EVENT, onFirstCard);
        gateTimeout = setTimeout(onFirstCard, FEED_PAINT_FALLBACK_MS);
      } else {
        scheduleTrack();
      }
    }

    // Listen for consent granted event to track immediately once acknowledged
    const onConsentGranted = () => {
      if (!cancelled) track();
    };

    if (typeof window !== "undefined") {
      window.addEventListener(COOKIE_CONSENT_EVENT, onConsentGranted);
    }

    return () => {
      cancelled = true;
      if (typeof window !== "undefined") {
        window.removeEventListener(FIRST_FEED_CARD_EVENT, onFirstCard);
      }
      if (gateTimeout !== null) clearTimeout(gateTimeout);
      if (idleId !== null && typeof window !== "undefined" && "cancelIdleCallback" in window) {
        (window as any).cancelIdleCallback(idleId);
      }
      if (fallbackTimeout !== null) {
        clearTimeout(fallbackTimeout);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener(COOKIE_CONSENT_EVENT, onConsentGranted);
      }
    };
  }, [pathname, searchParams]);

  return null;
}
