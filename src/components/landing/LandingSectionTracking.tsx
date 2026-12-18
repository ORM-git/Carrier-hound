"use client";

/**
 * Which section a landing visitor was on, and when they first reached it.
 *
 * Owner, 18 Dec 2026: PostHog stores a scroll percentage but not a section, so "which section were they on when they
 * left" could not be answered. The landing page already names its blocks in the markup - #top, #compare, #features,
 * #reviews, #founder, #wall, #faq, #preview - so this observes those ids rather than inventing new ones.
 *
 * One event per section per page load, carrying the section name and the scroll percentage at that moment, and nothing
 * else. It rides on the existing phCapture facade, so a visitor who has not consented sends nothing at all.
 *
 * Why an event rather than a property on $pageview: the pageview is sent once, at load, when no section has been
 * reached yet. The fact this needs is "the reader got as far as #features", which only exists later, so it has to be its
 * own event.
 */
import { useEffect } from "react";
import { phCapture } from "@/lib/analytics/posthog";

/** The landing page's named blocks, in page order. Ids come from the markup, not from this list's convenience. */
export const LANDING_SECTIONS = [
  "top",
  "compare",
  "features",
  "reviews",
  "founder",
  "wall",
  "faq",
  "preview",
] as const;

export const SECTION_EVENT = "landing_section_view";

/** Rounded percentage of the page the reader has scrolled, 0-100. */
export function scrollPercent(): number {
  if (typeof window === "undefined") return 0;
  const doc = document.documentElement;
  const scrollable = (doc.scrollHeight || 0) - (window.innerHeight || 0);
  if (scrollable <= 0) return 100;
  const pct = (window.scrollY / scrollable) * 100;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export default function LandingSectionTracking() {
  useEffect(() => {
    if (typeof window === "undefined" || typeof IntersectionObserver === "undefined") return;
    const seen = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const section = entry.target.id;
          if (!section || seen.has(section)) continue;
          seen.add(section);
          phCapture(SECTION_EVENT, { section, scroll_pct: scrollPercent() });
        }
      },
      { threshold: 0.25 },
    );
    for (const id of LANDING_SECTIONS) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  return null;
}
