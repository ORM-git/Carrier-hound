"use client";

import { useEffect, useRef } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";
import { captureAttribution } from "@/lib/analytics/utm";
import { readClientSession } from "@/lib/analytics/trackAuth";
import { enqueueTrackEvent } from "@/lib/analytics/trackQueue";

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
        const session = typeof window !== "undefined" ? readClientSession() : null;
        const userId = session?.userId ?? null;

        if (typeof window !== "undefined") {
          // Guests stay gated behind the cookie notice. A signed-in reader is recorded either way (owner, 31 Dec
          // 2026: "Fix it so you are sure that 499 came") - they accepted the terms at signup, and without this the
          // admin panel showed a paying account with zero activity because that browser never pressed OK.
          if (!readCookieConsent() && !userId) return;
          // First-touch UTM / referrer capture (sessionStorage only, nothing
          // leaves the device; consumed by future attribution-aware payloads).
          if (readCookieConsent()) captureAttribution(pathname);
        }

        const payload = {
          path: fullPath,
          referrer: typeof document !== "undefined" ? document.referrer : null,
          userId,
        };

        // Owner, 11 Dec: the page view shares one /api/track request with the web-vitals metrics, so a page load
        // sends one body instead of six. The queue attaches the session token at flush time.
        enqueueTrackEvent(payload);
      } catch (_) {
        // Fail silently
      }
    };

    let cancelled = false;
    let idleId: number | null = null;
    let fallbackTimeout: ReturnType<typeof setTimeout> | null = null;

    if (typeof window !== "undefined") {
      if ("requestIdleCallback" in window) {
        idleId = (window as any).requestIdleCallback(() => {
          if (!cancelled) track();
        }, { timeout: 1500 });
      } else {
        fallbackTimeout = setTimeout(() => {
          if (!cancelled) track();
        }, 100);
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
