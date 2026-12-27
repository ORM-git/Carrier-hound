"use client";

import { useEffect } from "react";
import { phCapture } from "@/lib/analytics/posthog";

/**
 * Landing section tracking (PostHog agent spec, 18 Dec).
 *
 * Fires `landing_section_viewed` once per section per page load, on first entry, when at least 15 percent of the
 * section is visible. Not dwell time: a dwell threshold drops the reader who scrolls fast but did see the section,
 * and the question being asked is "did they reach it". 15 rather than 50 percent because several sections are
 * taller than the viewport and can never reach half.
 *
 * The landing markup is the owner's HTML; this observes it and changes nothing - no wrapper, no attribute, no
 * layout. Selectors are the page's own, in DOM order: compare comes before features, and the wall before the faq.
 *
 * Consent: phCapture is the only way in. It no-ops without a consent record, queues before the library initialises,
 * and attaches the internal-session marker. Nothing here imports posthog-js or calls a client directly - that would
 * bypass the gate.
 */

const SECTIONS: ReadonlyArray<readonly [string, string]> = [
  ["hero", "section.hero"],
  // The job hub is a component's own section, not one of the page's, and it sits between the hero and the compare
  // block: the first thing a reader scrolls into. Leaving it out would report reach for every section but the one
  // most readers hit first.
  ["cm-jobhub", "section.cm-jobhub"],
  ["compare", "section.grind"],
  ["features", "section.hunt"],
  ["reviews", "section.proof"],
  ["founder", "section.founder"],
  ["wall", "section.wall"],
  ["faq", "section.faq"],
  ["preview", "section.cta"],
];

const THRESHOLD = 0.15;

/** Once per section per page load, not per mount: a remount (a StrictMode double effect, a route change back to
 *  "/") must not count the same section twice. */
const seen = new Set<string>();

export default function LandingSectionTracker() {
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const names = new Map<Element, string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.intersectionRatio < THRESHOLD) continue;
          const section = names.get(entry.target);
          if (!section || seen.has(section)) continue;
          seen.add(section);
          observer.unobserve(entry.target);
          phCapture("landing_section_viewed", { section, path: "/" });
        }
      },
      { threshold: THRESHOLD }
    );
    for (const [section, selector] of SECTIONS) {
      const element = document.querySelector(selector);
      if (!element) continue;
      names.set(element, section);
      observer.observe(element);
    }
    return () => observer.disconnect();
  }, []);

  return null;
}
