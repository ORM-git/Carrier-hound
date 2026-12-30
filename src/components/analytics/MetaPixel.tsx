"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";
import { loadMetaPixel, metaTrack, metaTrackPricingView } from "@/lib/analytics/metaPixel";

/**
 * Mounts the Meta pixel for the whole app (root layout), behind the cookie notice.
 *
 * Nothing happens until the visitor accepts: no script is injected and no event is queued, so a
 * first-time visitor's page makes no request to Meta at all. Pressing OK on the notice writes the
 * consent record and dispatches COOKIE_CONSENT_EVENT, and that is the moment the pixel loads and
 * the page the visitor is already reading gets its PageView - a mount-only check would lose every
 * visitor who accepts while reading a page, which is most of them.
 *
 * PageView is sent here rather than by the base snippet, because the app router swaps pages without
 * a document load: the base snippet's single PageView would count one page per session. The same
 * effect covers the first page after consent, every client-side route change, and consent landing
 * mid-session, and it keeps one PageView per path.
 */
export default function MetaPixel() {
  const pathname = usePathname();
  const lastTracked = useRef<string>("");

  useEffect(() => {
    if (!pathname) return;
    // Same exclusions as PageViewTracker: internal routes are not pages.
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;

    const trackIfConsented = () => {
      if (!readCookieConsent()) return;
      loadMetaPixel();
      if (lastTracked.current === pathname) return;
      lastTracked.current = pathname;
      metaTrack("PageView");
      if (pathname === "/pricing" || pathname.startsWith("/pricing/")) metaTrackPricingView();
    };

    trackIfConsented();

    // CookieNotice dispatches this when the visitor accepts, and again whenever it re-measures
    // itself, so the handler has to be idempotent: lastTracked is what makes a repeat a no-op.
    window.addEventListener(COOKIE_CONSENT_EVENT, trackIfConsented);
    return () => window.removeEventListener(COOKIE_CONSENT_EVENT, trackIfConsented);
  }, [pathname]);

  return null;
}
