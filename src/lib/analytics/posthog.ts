/**
 * PostHog analytics facade (client-side).
 *
 * Same consent contract as PageViewTracker and the funnel: nothing is initialized or captured
 * without an analytics consent record (readCookieConsent). The key/host come only from
 * NEXT_PUBLIC_POSTHOG_KEY / NEXT_PUBLIC_POSTHOG_HOST env vars; with no key set the whole module
 * is a silent no-op. Fail-open everywhere: analytics never breaks a user flow.
 *
 * Identify uses the Supabase user id only - never email, name or other PII.
 */
import type { PostHog } from "posthog-js";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";

let client: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;

export function getPostHogKey(): string {
  return (process.env.NEXT_PUBLIC_POSTHOG_KEY || "").trim();
}

export function getPostHogHost(): string {
  return (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").trim();
}

/**
 * Initialize PostHog exactly once, only with consent and a configured key. Returns the client,
 * or null when analytics stays off. The library is imported lazily so an unconfigured deploy
 * never pays the bundle cost at runtime.
 */
export async function initPostHog(): Promise<PostHog | null> {
  if (typeof window === "undefined") return null;
  if (client) return client;
  if (!getPostHogKey()) return null;
  if (!readCookieConsent()) return null;
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const { default: posthog } = await import("posthog-js");
        posthog.init(getPostHogKey(), {
          api_host: getPostHogHost(),
          autocapture: true,
          // Pageviews are captured manually on app-router route changes (see PostHogProvider);
          // the library's own history listener would double-count hash/filter URL updates.
          capture_pageview: false,
          capture_pageleave: true,
        });
        client = posthog;
        return client;
      } catch {
        initPromise = null;
        return null;
      }
    })();
  }
  return initPromise;
}

/** True when a capture right now would leave the device (client ready and consent still present). */
function canCapture(): boolean {
  try {
    return client !== null && readCookieConsent();
  } catch {
    return false;
  }
}

/** Capture one event. No-op without consent, without a configured/initialized client, or on the server. */
export function phCapture(event: string, properties?: Record<string, unknown>): void {
  try {
    if (!canCapture()) return;
    client!.capture(event, properties);
  } catch {
    // fail-open
  }
}

/** Identify the signed-in user by Supabase user id only (no email/PII). */
export function phIdentify(userId: string): void {
  try {
    if (!canCapture() || !userId) return;
    client!.identify(userId);
  } catch {
    // fail-open
  }
}

/** Reset the anonymous identity on logout. */
export function phReset(): void {
  try {
    if (!client) return;
    client.reset();
  } catch {
    // fail-open
  }
}
