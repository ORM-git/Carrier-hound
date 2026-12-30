/**
 * Meta (Facebook) Pixel - client facade.
 *
 * What this is for: ad-side numbers that PostHog cannot see. Like everything else in
 * src/lib/analytics, this module is consent-gated through readCookieConsent(): until the visitor
 * accepts the cookie notice the base script is not injected and no event is queued, so the page
 * sends Meta nothing at all - no script request, no PageView, no event. That is the owner's chosen
 * trade on 30 Dec (a pixel that cannot count non-consenting ad traffic), and it is what /privacy
 * tells visitors. Consent given mid-session is picked up by <MetaPixel />, which loads the pixel
 * and sends the PageView for the page the visitor is already on.
 *
 * The gate lives in this file, in loadMetaPixel() and metaTrack(), not at the call sites, so a
 * caller cannot fire an event without consent by forgetting a check.
 *
 * The pixel id comes only from NEXT_PUBLIC_META_PIXEL_ID. With no id set the whole module is a
 * silent no-op - no script, no queue, no request - so this ships ahead of the id and the id
 * arrives as an environment variable rather than a code change.
 *
 * Fail-open everywhere: analytics never breaks a page, and nothing here is in the critical path.
 *
 * Observable on purpose. A pixel that loads but whose events never fire looks exactly like no
 * pixel at all, so every fire is recorded on `window.__cmMetaPixel.events` (bounded) and logged
 * to the console, and the id is mirrored onto `<html data-meta-pixel="...">`. To confirm a fire:
 *
 *   1. DevTools console: `__cmMetaPixel` -> { id, loaded, scriptRequested, events: [...] }.
 *   2. Network tab, filter "facebook": one POST to `https://www.facebook.com/tr?id=<id>&ev=<Event>`.
 *   3. Meta Events Manager -> Test Events, with the browser on the pixel's test code.
 *   4. The Meta Pixel Helper extension, which lists the events the page sent.
 *
 * Event names are Meta's standard ones wherever one exists, so the ads dashboard reads them
 * without a custom mapping:
 *
 *   page view          -> PageView
 *   pricing viewed     -> ViewContent        (Meta has no "pricing page viewed"; ViewContent is
 *                                             the standard event for a page a reader is interested in)
 *   signup completed   -> CompleteRegistration
 *   checkout started   -> InitiateCheckout
 *   payment success    -> Purchase
 */

import { readCookieConsent } from "@/lib/analytics/cookieConsent";

/** The only place the pixel id is read from. */
export const META_PIXEL_ID_ENV = "NEXT_PUBLIC_META_PIXEL_ID";

/** Meta's base script. The host is allowed in script-src by public/_headers and netlify.toml. */
const META_SCRIPT_SRC = "https://connect.facebook.net/en_US/fbevents.js";

/** Bounded trail: enough to see a whole session's funnel, small enough to leave in memory. */
const MAX_RECORDED_EVENTS = 100;

/** Pixel ids are digits. A half-copied or placeholder value must not produce a silently dead pixel. */
const PIXEL_ID_PATTERN = /^\d{6,20}$/;

export type MetaEventName =
  | "PageView"
  | "ViewContent"
  | "CompleteRegistration"
  | "InitiateCheckout"
  | "Purchase";

export type MetaEventParams = Record<string, unknown>;

export interface MetaPixelEventRecord {
  event: string;
  params?: MetaEventParams;
  at: number;
}

export interface MetaPixelDebug {
  id: string;
  /** The base script finished loading. */
  loaded: boolean;
  /** The base script was injected (it may still be in flight, or blocked by a blocker or the CSP). */
  scriptRequested: boolean;
  events: MetaPixelEventRecord[];
}

interface FbqFunction {
  (...args: unknown[]): void;
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[][];
  push?: unknown;
  loaded?: boolean;
  version?: string;
}

declare global {
  interface Window {
    fbq?: FbqFunction;
    _fbq?: FbqFunction;
    __cmMetaPixel?: MetaPixelDebug;
  }
}

/**
 * Whether the visitor has accepted the cookie notice. Consent is the only gate on this module: with
 * no record - a first-time visitor, a cleared browser, a visitor who switched accounts - the pixel
 * stays inert, exactly as if no id were configured.
 */
export function isMetaPixelConsented(): boolean {
  if (typeof window === "undefined") return false;
  return readCookieConsent();
}

/**
 * The configured pixel id, or "" when the pixel is not configured. A value that is not a pixel id
 * is reported once and treated as unset, so a typo shows up in the console instead of as a pixel
 * that never reports.
 */
export function getMetaPixelId(): string {
  const raw = (process.env.NEXT_PUBLIC_META_PIXEL_ID || "").trim();
  if (!raw) return "";
  if (!PIXEL_ID_PATTERN.test(raw)) {
    warnOnce(
      `[meta-pixel] ${META_PIXEL_ID_ENV} is set but is not a pixel id (${raw.length} chars; expected 6-20 digits). The pixel stays off.`,
    );
    return "";
  }
  return raw;
}

const warned = new Set<string>();
function warnOnce(message: string): void {
  if (warned.has(message)) return;
  warned.add(message);
  try {
    console.warn(message);
  } catch {
    // fail-open: no console, no warning
  }
}

function debugState(id: string): MetaPixelDebug {
  const existing = window.__cmMetaPixel;
  if (existing && existing.id === id) return existing;
  const fresh: MetaPixelDebug = { id, loaded: false, scriptRequested: false, events: [] };
  window.__cmMetaPixel = fresh;
  return fresh;
}

/**
 * Meta's own queue stub: `fbq` exists immediately, calls made before fbevents.js arrives are
 * queued, and the library replays them when it loads. Reproduced here rather than injected as a
 * string so the calls are typed and testable.
 */
function ensureFbq(): FbqFunction {
  if (window.fbq) return window.fbq;
  const fbq = function (...args: unknown[]): void {
    const self = fbq as FbqFunction;
    if (typeof self.callMethod === "function") self.callMethod(...args);
    else (self.queue = self.queue || []).push(args);
  } as FbqFunction;
  fbq.queue = [];
  fbq.loaded = true;
  fbq.version = "2.0";
  fbq.push = fbq;
  window.fbq = fbq;
  if (!window._fbq) window._fbq = fbq;
  return fbq;
}

/**
 * Inject the base script and initialise the pixel once. Safe to call on every mount: the second
 * call is a no-op. Returns false when there is no browser, when the visitor has not consented, or
 * when the pixel is not configured - and in all three cases nothing is requested from Meta.
 *
 * The base snippet's own `fbq('track', 'PageView')` is deliberately omitted: <MetaPixel />
 * sends PageView on mount and on every route change, so the first page view is counted once
 * rather than twice.
 */
export function loadMetaPixel(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  if (!isMetaPixelConsented()) return false;
  const id = getMetaPixelId();
  if (!id) return false;
  const state = debugState(id);
  const fbq = ensureFbq();
  // Readable proof of wiring even when the script is blocked by an ad blocker: the id is on the
  // document before any network call is made.
  try {
    document.documentElement.setAttribute("data-meta-pixel", id);
  } catch {
    // fail-open
  }
  if (state.scriptRequested) return true;
  state.scriptRequested = true;
  try {
    const script = document.createElement("script");
    script.async = true;
    script.src = META_SCRIPT_SRC;
    script.setAttribute("data-cm-meta-pixel", "1");
    script.onload = () => {
      state.loaded = true;
    };
    script.onerror = () => {
      // Blocked by an ad blocker or by our own CSP. The queue keeps the events; they never leave
      // the page, which is exactly the failure that has no other symptom.
      warnOnce("[meta-pixel] the base script did not load (blocked by an extension or by the CSP?)");
    };
    const first = document.getElementsByTagName("script")[0];
    if (first && first.parentNode) first.parentNode.insertBefore(script, first);
    else document.head.appendChild(script);
    fbq("init", id);
  } catch {
    return false;
  }
  return true;
}

/**
 * Send one standard event. No-op outside a browser, without a configured id, or before the visitor
 * has consented - an event that happens before consent is dropped rather than buffered, because a
 * queue replayed after the fact would send the very page view consent was meant to hold back.
 * Returns whether the call was queued, which is what the tests and the console trail read.
 */
export function metaTrack(event: MetaEventName | string, params?: MetaEventParams): boolean {
  if (typeof window === "undefined") return false;
  if (!isMetaPixelConsented()) return false;
  const id = getMetaPixelId();
  if (!id) return false;
  try {
    const state = debugState(id);
    if (!state.scriptRequested) loadMetaPixel();
    const fbq = ensureFbq();
    fbq("track", event, params ?? {});
    state.events.push({ event, params, at: Date.now() });
    if (state.events.length > MAX_RECORDED_EVENTS) state.events.shift();
    try {
      console.info(`[meta-pixel] track ${event}`, params ?? {});
    } catch {
      // fail-open
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Send an event at most once per browser session. Used for the conversions where a second fire is
 * a wrong number rather than a duplicated click: a signup is one per account, a purchase is one
 * per payment. Storage is sessionStorage, so a new tab is a new session and a refresh inside the
 * same tab is not - which is the behaviour we want for a tour or a re-rendered page.
 *
 * Where storage is blocked the call fires anyway: a duplicate conversion is a smaller problem than
 * a missing one, and the caller usually has a second dedupe (an order id, a user id).
 */
export function metaTrackOnce(key: string, event: MetaEventName | string, params?: MetaEventParams): boolean {
  if (typeof window === "undefined") return false;
  const storageKey = `cm_meta_${key}`;
  try {
    if (window.sessionStorage.getItem(storageKey) === "1") return false;
  } catch {
    // storage blocked: fall through and fire
  }
  const sent = metaTrack(event, params);
  if (sent) {
    try {
      window.sessionStorage.setItem(storageKey, "1");
    } catch {
      // fail-open
    }
  }
  return sent;
}

/** Signup completed -> CompleteRegistration. Keyed by account, so two call sites cannot double it. */
export function metaTrackSignup(userId: string | null | undefined): boolean {
  if (!userId) return false;
  return metaTrackOnce(`signup:${userId}`, "CompleteRegistration", { status: true });
}

/** Pricing viewed -> ViewContent, once per session: a reader comparing plans is one visit. */
export function metaTrackPricingView(): boolean {
  return metaTrackOnce("viewcontent:pricing", "ViewContent", {
    content_name: "Pricing",
    content_category: "pricing",
  });
}

export interface MetaCheckoutParams {
  planCode?: string | null;
  addonCode?: string | null;
  /** Amount in the currency's minor unit (paise), as the server's order row carries it. */
  amountMinor?: number | null;
  currency?: string | null;
}

function checkoutParams(input: MetaCheckoutParams): MetaEventParams {
  const params: MetaEventParams = { content_category: input.addonCode ? "addon" : "plan" };
  const name = input.addonCode || input.planCode;
  if (name) params.content_name = name;
  // Value and currency travel together or not at all: Meta rejects a value without a currency and
  // reads a currency without a value as zero.
  const value = typeof input.amountMinor === "number" ? Math.round(input.amountMinor) / 100 : null;
  if (value !== null && Number.isFinite(value) && value > 0 && input.currency) {
    params.value = value;
    params.currency = input.currency;
  }
  return params;
}

/** Checkout started -> InitiateCheckout, at the moment the payment sheet opens. */
export function metaTrackInitiateCheckout(input: MetaCheckoutParams): boolean {
  return metaTrack("InitiateCheckout", checkoutParams(input));
}

/**
 * Payment success -> Purchase. `transactionId` (the provider payment id, or the subscription id
 * when a subscription's first charge carries no payment id) is the dedupe key, so a retried
 * verification cannot count the same payment twice.
 */
export function metaTrackPurchase(
  input: MetaCheckoutParams & { transactionId?: string | null },
): boolean {
  const params = checkoutParams(input);
  const key = input.transactionId ? `purchase:${input.transactionId}` : "";
  if (!key) return metaTrack("Purchase", params);
  return metaTrackOnce(key, "Purchase", params);
}
