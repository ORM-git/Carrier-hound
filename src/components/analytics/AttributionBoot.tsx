"use client";

import { captureLandingAttribution } from "@/lib/analytics/utm";

/**
 * First-touch campaign capture at the earliest client moment the browser allows.
 *
 * The capture runs at module evaluation, not in an effect: every CTA on the landing page is a
 * plain <a>, so each click is a full page load, and a capture that waited for hydration - let
 * alone for cookie consent - can lose the campaign for good. Measured on production 13 Dec: a
 * visitor who landed on a fully marked ad URL and accepted cookies on /signup instead of the
 * landing page ended up with no utm_* or fbclid anywhere in the session.
 *
 * Nothing is sent from here: the record is local, session-scoped and identifier-free, and the
 * analytics facade still refuses to initialize or capture without consent. The component renders
 * nothing; it exists so the layout mounts this module early in the client bundle.
 */
if (typeof window !== "undefined") {
  captureLandingAttribution();
}

export default function AttributionBoot() {
  return null;
}
