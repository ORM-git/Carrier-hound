/**
 * Internal-traffic marker for sessions that are ours before anyone signs in.
 *
 * The existing marker (src/lib/analytics/posthog.ts `internalTrafficProperties`, and the server-side list in
 * internalUsers.server.ts) is decided at identify, so it only ever catches a signed-in session. Our own QA lanes
 * spend most of their time signed out - the landing page, /pricing, the paywall, /signup, /demo - and every event
 * they produce there was counted as a customer's. Owner, 17 Dec: those are the surfaces the paywall change lands on,
 * so the traffic has to be marked from the first event, not from the first sign-in.
 *
 * How a browser gets marked: src/middleware.ts sets a first-party `cm_internal=1` cookie when a request carries
 * `?cm_internal=1`. A lane opens that URL once when it creates its browser profile; every later visit in that
 * profile is marked, signed out included.
 *
 * What it does with the marker: the client flags the session as `$internal_or_test_user` - the person property the
 * project's "Internal / Test users" cohort (780573) and its internal/test filter act on, and an event property as
 * well (see phCapture) so a read that never identifies still sees it.
 *
 * Fail-open and consent-gated like the rest of this folder: no consent means nothing is marked or sent, and any
 * failure is "not internal" rather than a broken page.
 */

import { readCookieConsent } from "@/lib/analytics/cookieConsent";

/** The cookie src/middleware.ts sets, and the query parameter that sets it. */
export const INTERNAL_SESSION_COOKIE = "cm_internal";
const INTERNAL_SESSION_VALUE = "1";

/** True when this browser carries the marker cookie. Never throws. */
export function isInternalSessionMarked(): boolean {
  try {
    if (typeof document === "undefined" || !document.cookie) return false;
    return document.cookie.split(";").some((raw) => {
      const [name, ...value] = raw.trim().split("=");
      return (
        name === INTERNAL_SESSION_COOKIE &&
        decodeURIComponent(value.join("=")) === INTERNAL_SESSION_VALUE
      );
    });
  } catch {
    return false;
  }
}

/**
 * The properties a marked session should carry: `{}` for everyone else, and `{}` without consent.
 * One object, so the person property and the event property can never disagree.
 */
export function internalSessionProperties(): Record<string, boolean> {
  try {
    if (!readCookieConsent()) return {};
    return isInternalSessionMarked() ? { $internal_or_test_user: true } : {};
  } catch {
    return {};
  }
}
