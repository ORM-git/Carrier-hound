/**
 * First-touch campaign attribution capture.
 *
 * Reads the campaign parameters the visitor actually arrived with (utm_* plus the ad-platform
 * click ids: fbclid, gclid, msclkid, ttclid, igshid) and the referrer once per browser tab,
 * and stores them in sessionStorage under `cm_attribution`. First touch wins: a later page in
 * the same tab never overwrites the record, so the campaign that produced the visit survives
 * navigation, a sign-in round trip and a full page load.
 *
 * Why capture runs before cookie consent
 * --------------------------------------
 * The record is the campaign the visitor arrived with - a value already sitting in the URL of
 * the page they asked for - and it holds no identifier: no user id, no cookie, no device or
 * person data, and it dies with the tab. It is written on the first client tick so that a click
 * on a plain <a> CTA (every landing-page CTA is one, so each click is a full page load) cannot
 * outrun it. Sending anything anywhere is still strictly consent-gated: the PostHog facade
 * registers these values only after consent, and every payload builder checks consent first.
 * Capturing this at first landing is what makes paid attribution possible at all: the previous
 * version captured it from a consent-gated pageview, so a visitor who accepted cookies anywhere
 * other than the landing page lost the campaign permanently (verified on production 13 Dec).
 *
 * The stored object is also exposed via getAttribution() for signup / early-access payloads and
 * campaignEventProperties() for analytics super properties.
 */

export interface Attribution {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  utmContent?: string;
  utmId?: string;
  fbclid?: string;
  gclid?: string;
  msclkid?: string;
  ttclid?: string;
  igshid?: string;
  referrer?: string;
  landingPath?: string;
  capturedAt: string;
}

export const ATTRIBUTION_STORAGE_KEY = "cm_attribution";

/**
 * Stored field -> URL parameter. The URL parameter is also the property name PostHog reads
 * (`utm_source`, `fbclid`, ...), so one table serves both the capture and the analytics payload.
 */
export const CAMPAIGN_PARAMS: ReadonlyArray<[keyof Attribution, string]> = [
  ["utmSource", "utm_source"],
  ["utmMedium", "utm_medium"],
  ["utmCampaign", "utm_campaign"],
  ["utmTerm", "utm_term"],
  ["utmContent", "utm_content"],
  ["utmId", "utm_id"],
  ["fbclid", "fbclid"],
  ["gclid", "gclid"],
  ["msclkid", "msclkid"],
  ["ttclid", "ttclid"],
  ["igshid", "igshid"],
];

/** Returns the stored attribution for this tab, if any. */
export function getAttribution(): Attribution | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.sessionStorage.getItem(ATTRIBUTION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Attribution) : null;
  } catch {
    return null;
  }
}

/**
 * Captures first-touch attribution from the current URL, once per tab. Safe to call on every
 * page load and from every entry point: an existing record is returned untouched, and nothing
 * is stored when the visit carries neither a campaign parameter nor a referrer.
 */
export function captureLandingAttribution(pathname?: string): Attribution | null {
  try {
    if (typeof window === "undefined") return null;
    const existing = getAttribution();
    if (existing) return existing;

    const params = new URLSearchParams(window.location.search);
    const attribution: Attribution = { capturedAt: new Date().toISOString() };
    let hasCampaign = false;
    for (const [field, key] of CAMPAIGN_PARAMS) {
      const value = params.get(key);
      if (value) {
        attribution[field] = value.slice(0, 200);
        hasCampaign = true;
      }
    }
    if (document.referrer) {
      attribution.referrer = document.referrer.slice(0, 500);
    }
    const path = pathname || window.location.pathname;
    if (path) {
      attribution.landingPath = path.slice(0, 200);
    }
    // Store only when there is something worth keeping.
    if (!hasCampaign && !attribution.referrer) return null;

    window.sessionStorage.setItem(
      ATTRIBUTION_STORAGE_KEY,
      JSON.stringify(attribution)
    );
    return attribution;
  } catch {
    // Attribution capture is best-effort and must never break the app.
    return null;
  }
}

/**
 * Backwards-compatible alias kept for existing callers (the consent-gated pageview tracker).
 * The capture itself is first-touch and idempotent, so calling it from both places is safe.
 */
export function captureAttribution(pathname: string): void {
  captureLandingAttribution(pathname);
}

/**
 * The stored campaign set as analytics event properties, named the way PostHog names them
 * (`utm_source`, `fbclid`, ...). Empty when the tab has no first-touch campaign.
 */
export function campaignEventProperties(
  attribution: Attribution | null = getAttribution()
): Record<string, string> {
  const properties: Record<string, string> = {};
  if (!attribution) return properties;
  for (const [field, key] of CAMPAIGN_PARAMS) {
    const value = attribution[field];
    if (typeof value === "string" && value) properties[key] = value;
  }
  return properties;
}
