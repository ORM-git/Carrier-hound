import { COOKIE_CONSENT_KEY, COOKIE_CONSENT_VERSION } from "@/components/CookieNotice";
import { readVersioned } from "@/lib/storage/versioned";
import { readSessionCookieUserId } from "@/lib/auth/cookieSession";

/**
 * Single consent gate for all telemetry. Consent exists only when the stored
 * record parses through the versioned reader to exactly `true`: a corrupt
 * payload, a `false` value, an envelope written by a newer build, or legacy
 * junk all read as no-consent - identical to how CookieNotice itself decides.
 *
 * The record also carries the account that gave it, beside `data` so the payload
 * stays a boolean. A signed-in reader is bound to that account; a signed-out
 * visitor keeps the browser-wide behaviour.
 */
export function readCookieConsent(): boolean {
  try {
    const given =
      readVersioned<boolean>(COOKIE_CONSENT_KEY, {
        version: COOKIE_CONSENT_VERSION,
        fallback: false,
        migrate: (from, raw) => (from === 0 ? raw === true || raw === "true" : raw),
        validate: (d): d is boolean => typeof d === "boolean",
      }) === true;
    if (!given) return false;
    // No document means no session to bind to: server-side rendering, a build step, or a test harness that
    // stubs localStorage and nothing else. That reads as the browser-wide consent it has always been.
    const userId = typeof document === "undefined" ? null : readSessionCookieUserId(document.cookie);
    if (!userId) return true;
    const owner = readCookieConsentOwner();
    // An ownerless record is this browser's own consent: given before a sign-in, or migrated from the
    // pre-owner build (v0 raw "true"). The same visitor is still reading, so it counts - and it is bound to
    // the account now reading, so the next load takes the ordinary owner path instead of asking again.
    // A record owned by a DIFFERENT account still does not count: that is the deleted-account rule.
    if (!owner) {
      writeCookieConsentRecord(true, userId);
      return true;
    }
    return owner === userId;
  } catch {
    return false;
  }
}

/** The account that gave the stored consent, or null when the record carries none. */
export function readCookieConsentOwner(): string | null {
  try {
    const raw = window.localStorage.getItem(COOKIE_CONSENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const owner = parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>).owner
      : null;
    return typeof owner === "string" && owner ? owner : null;
  } catch {
    return null;
  }
}

/**
 * The only writer for the consent record. `owner` sits beside `data`, never inside it, so the payload
 * stays a boolean and readVersioned<boolean> keeps its validator. A null owner deliberately removes
 * any retained owner: that is what a signed-out dismissal means.
 */
export function writeCookieConsentRecord(given: boolean, owner: string | null): void {
  try {
    const envelope: Record<string, unknown> = { v: COOKIE_CONSENT_VERSION, data: given };
    if (owner) envelope.owner = owner;
    window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(envelope));
  } catch {}
}

export function clearCookieConsent(): void {
  try {
    window.localStorage.removeItem(COOKIE_CONSENT_KEY);
  } catch {}
}
