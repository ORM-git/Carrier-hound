"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { loadMetaPixel, metaTrack, metaTrackPricingView } from "@/lib/analytics/metaPixel";

/**
 * Mounts the Meta pixel for the whole app (root layout), once the id is configured.
 *
 * Not behind the cookie notice: the point of the pixel is the ad traffic PostHog cannot see, and
 * Meta's default is to fire on page load. See src/lib/analytics/metaPixel.ts for the facade, the
 * standard event names, and how to confirm a fire.
 *
 * PageView is sent here rather than by the base snippet, because the app router swaps pages
 * without a document load: the base snippet's single PageView would count one page per session.
 * The first mount and every client-side route change go through the same effect, so there is
 * exactly one PageView per page.
 */
export default function MetaPixel() {
  const pathname = usePathname();

  // The base script and the init call. Safe to run on every mount - the facade loads it once.
  useEffect(() => {
    loadMetaPixel();
  }, []);

  useEffect(() => {
    if (!pathname) return;
    // Same exclusions as PageViewTracker: internal routes are not pages.
    if (pathname.startsWith("/_next") || pathname.startsWith("/api/")) return;
    metaTrack("PageView");
    if (pathname === "/pricing" || pathname.startsWith("/pricing/")) metaTrackPricingView();
  }, [pathname]);

  return null;
}
