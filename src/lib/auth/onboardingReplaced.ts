import { readCookieValue } from "@/lib/demo/demoCategoryCookie";

/**
 * Marks one arrival at /jobs that replaced the setup page the reader asked for (row 407, 26 Dec 2026), so the feed can
 * say so. A cookie, because the middleware and the page both send that reader on, and the address has to stay clean.
 */
export const ONBOARDING_REPLACED_COOKIE = "cm_onb_replaced";

/** Short, so a mark that no page read cannot speak for a later visit. */
export const ONBOARDING_REPLACED_MAX_AGE_SECONDS = 60;

/** True when the replacement page is the feed, which is the page that reads the mark. */
export function replacedByFeed(destination: string): boolean {
  return destination.split(/[?#]/)[0] === "/jobs";
}

export function markOnboardingReplaced(): void {
  document.cookie = `${ONBOARDING_REPLACED_COOKIE}=1; path=/; max-age=${ONBOARDING_REPLACED_MAX_AGE_SECONDS}; samesite=lax; secure`;
}

/** Reads the mark and removes it: it speaks for one arrival. */
export function consumeOnboardingReplaced(): boolean {
  if (readCookieValue(document.cookie, ONBOARDING_REPLACED_COOKIE) !== "1") return false;
  document.cookie = `${ONBOARDING_REPLACED_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
  return true;
}

/** Sign-out drops the mark: it belongs to one reader's arrival, not to the device (row 578, 1 Jan 2027). */
export function clearOnboardingReplaced(): void {
  if (typeof document === "undefined") return;
  document.cookie = `${ONBOARDING_REPLACED_COOKIE}=; path=/; max-age=0; samesite=lax; secure`;
}
