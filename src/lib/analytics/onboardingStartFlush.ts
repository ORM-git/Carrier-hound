/**
 * The onboarding arrival, held until the reader answers the cookie banner.
 *
 * onboarding_started is emitted at mount, and phCapture drops (it does not queue) anything captured without
 * consent, so a reader who answers the banner after the page mounts is never counted: 136 people loaded
 * /onboarding in 14 days and 10 were recorded. This holds the arrival in memory instead and sends it the moment
 * consent is granted, carrying the time the reader actually arrived.
 *
 * Nothing here sends before consent. The only write before the banner is answered is to a variable.
 */
import { COOKIE_CONSENT_EVENT } from "@/components/CookieNotice";
import { hasAnalyticsConsent, trackFunnelEvent } from "@/lib/analytics/funnel";
import { phCapture } from "@/lib/analytics/posthog";

/** An arrival older than this belongs to an earlier visit and must not flush as this visit's start. */
const VISIT_WINDOW_MS = 30 * 60 * 1000;

let pending: { at: Date; path: string } | null = null;

/** Record an arrival that cannot be sent yet. Call only when consent is absent. */
export function markOnboardingStartPending(path = "/onboarding"): void {
  pending = { at: new Date(), path };
}

/** Drop the held arrival. Called on unmount so a later visit cannot inherit it. */
export function clearPendingOnboardingStart(): void {
  pending = null;
}

/**
 * Send the held arrival, once.
 *
 * Safe to call on every consent event: it does nothing without consent, nothing without a held arrival, and
 * nothing for an arrival from an earlier visit.
 *
 * The clear happens BEFORE the send, and that ordering is what makes this one-per-visit: the pending check
 * alone would send twice if two consent events arrived in the same tick. Do not reorder these two lines.
 */
export function flushPendingOnboardingStart(): void {
  const held = pending;
  if (!held) return;
  if (!hasAnalyticsConsent()) return;
  if (Date.now() - held.at.getTime() > VISIT_WINDOW_MS) {
    pending = null;
    return;
  }
  pending = null;
  trackFunnelEvent("onboarding_started", {
    path: held.path,
    metadata: { arrival_at: held.at.toISOString() },
  });
  // The arrival time travels as a property: phCapture(event, properties) forwards to client.capture(event, payload),
  // so a `timestamp` here is recorded as a property of the event and PostHog's own event time stays the moment of
  // capture. The funnel row carries the arrival in metadata.arrival_at, which is the value a query can trust.
  phCapture("onboarding_started", { timestamp: held.at });
}

/**
 * Listen for the banner's answer while the onboarding page is mounted, and drop the held arrival when it
 * unmounts.
 *
 * COOKIE_CONSENT_EVENT also fires when the banner merely appears or hides (it carries height and visible), so
 * this listener never treats the event itself as consent: the flush re-reads the stored consent record.
 */
export function watchOnboardingStartConsent(): () => void {
  if (typeof window === "undefined") return () => {};
  const onConsent = () => flushPendingOnboardingStart();
  window.addEventListener(COOKIE_CONSENT_EVENT, onConsent);
  return () => {
    window.removeEventListener(COOKIE_CONSENT_EVENT, onConsent);
    clearPendingOnboardingStart();
  };
}
