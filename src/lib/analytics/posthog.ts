/**
 * PostHog analytics facade (client-side).
 *
 * Same consent contract as PageViewTracker and the funnel: nothing is initialized or captured
 * without an analytics consent record (readCookieConsent). The key/host come only from
 * NEXT_PUBLIC_POSTHOG_KEY / NEXT_PUBLIC_POSTHOG_HOST env vars; with no key set the whole module
 * is a silent no-op. Fail-open everywhere: analytics never breaks a user flow.
 *
 * Performance contract (CI perf + bundle budgets): the library is NEVER in the critical path.
 * It loads via dynamic import (its own async chunk) of the slim build plus only the autocapture
 * extension, and init waits for window load + idle time. Nothing here imports posthog-js
 * statically, so no layout/page chunk carries it.
 *
 * Identify uses the Supabase user id only - never email, name or other PII.
 */
import type { PostHog, PostHogConfig } from "posthog-js/dist/module.slim";
import { readCookieConsent } from "@/lib/analytics/cookieConsent";
import { readCookieUserEmail } from "@/lib/analytics/trackAuth";
import {
  internalSessionProperties,
  isInternalSessionMarked,
} from "@/lib/analytics/internalSession";

let client: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;

// Events fired between consent and the idle-time init land here (bounded; analytics is
// best-effort, never a reason to hold the library in the critical path).
const PRE_INIT_QUEUE_LIMIT = 20;
type QueuedEvent = { event: string; properties?: Record<string, unknown> };
let preInitQueue: QueuedEvent[] = [];
// Latest identify before init; applied on init so queued and later events land on the person.
let pendingIdentify: { userId: string; properties?: Record<string, unknown> } | null = null;
// Session-wide properties (campaign attribution) captured before init completed.
let pendingRegister: Record<string, unknown> | null = null;

/**
 * Single switch for session replay (owner, 2 Dec). false = recording fully off at init.
 * The recorder itself lazy-loads from the PostHog CDN after init, never from our bundle.
 */
const SESSION_RECORDING_ENABLED = true;

/**
 * Session-replay masking policy (17 Dec).
 *
 * Replays are kept 30 days and cannot be recalled or redacted, so anything recorded unmasked is exposed for good.
 * The product renders personal data as page TEXT, not only in inputs (resume lines, profile fields, the signed-in
 * email and phone), so text masking cannot be dropped - it has to name the surfaces that carry that text.
 *
 * The rule is opt-in by container: an element marked `data-ph-mask` and everything under it is masked. Surfaces that
 * render personal text carry the marker at their root, so one attribute covers every field inside, and the text
 * that makes a replay worth watching (headings, filter names, button labels, job cards) stays readable.
 *
 * Where the marker is, and why:
 * - The app shell masks a page's whole content by default (LoggedInAppShell `maskContent`), and the two shell pages
 *   that carry no personal text (/pricing, /radar) opt out explicitly. A new page is masked until it says otherwise.
 * - Non-shell personal surfaces carry it at the page root: /onboarding, and /admin is blocked outright (below).
 * - Shared chrome that shows the account (top bar name, account menu, nav drawer, guide header, paywall) is marked
 *   element by element, because the same bar renders the readable nav on every page.
 * - Components that quote resume or preference text on an otherwise public page (fit diagnostics, resume confirm,
 *   tailor/cover letter, why-match, the preferences sheet) are marked at their root, portals included.
 *
 * Anything that cannot be shown to carry no personal data stays masked.
 */
export const REPLAY_MASK_TEXT_SELECTOR = "[data-ph-mask]";

/**
 * Elements that are not recorded at all (no DOM, no text). The password/payment fields are the original list; the
 * admin panel is added here because it renders other people's accounts - a replay of it can only be a liability.
 */
export const REPLAY_BLOCK_SELECTOR =
  'input[type="password"], [data-ph-block], .ph-block, [id*="razorpay"], [class*="razorpay"], [id*="stripe"], [class*="stripe"]';

export function getPostHogKey(): string {
  return (process.env.NEXT_PUBLIC_POSTHOG_KEY || "").trim();
}

/** Hosts where `next dev` runs. Analytics is a no-op there without a key, and the env var is how a local run points at
 *  a different PostHog host, so the proxy path would only get in the way. Every one of these has a test. */
const DEV_HOSTS = ["localhost", "127.0.0.1", "[::1]"] as const;

export function isDevHost(hostname: string): boolean {
  return (DEV_HOSTS as readonly string[]).includes(hostname) || hostname.endsWith(".local");
}

/**
 * Where the SDK sends its requests.
 *
 * In a deployed build this is our own origin at `/e`, served by the reverse proxy in
 * src/app/e/[[...path]]/route.ts. Ad blockers hold lists of analytics domains and drop requests to them, and ad
 * traffic carries more blockers than organic traffic, so same-origin is the only capture-loss cause we can fix.
 *
 * It overrides NEXT_PUBLIC_POSTHOG_HOST rather than falling back from it, deliberately: the variable is set to
 * `https://us.i.posthog.com` in the Pages Production environment, so a fallback would never apply there - we would
 * merge it, believe the proxy was in use, and every event would still go to PostHog's domain. The variable stays in
 * place and unused, because changing it means a whole-map PATCH that returns sixteen secrets empty.
 */
export function getPostHogHost(): string {
  const configured = (process.env.NEXT_PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com").trim();
  if (typeof window !== "undefined" && window.location) {
    if (isDevHost(window.location.hostname)) return configured;
    // Absolute same-origin rather than a bare "/e": the SDK builds request URLs from this value, and an absolute URL
    // cannot be resolved against the wrong base by a caller that runs outside the document.
    return `${window.location.origin}/e`;
  }
  return configured;
}

let warnedAboutHost = false;

/**
 * Say so, once, when the resolved host is not this origin.
 *
 * Without this a wrong value is invisible: capture keeps flowing to whatever host the SDK was given, the proxy sits
 * unused, and the only symptom is a number that looks low - indistinguishable from a reader who never consented.
 * Reported on two channels because the early-error sink is consent-gated and would be silent in exactly the case
 * worth catching, so the console carries it unconditionally and the sink carries it for a consented reader.
 */
export function warnIfHostIsNotThisOrigin(host: string): boolean {
  if (typeof window === "undefined" || !window.location) return false;
  const { origin, hostname, pathname } = window.location;
  if (isDevHost(hostname)) return false;
  if (host === origin || host.startsWith(`${origin}/`)) return false;
  if (warnedAboutHost) return false;
  warnedAboutHost = true;
  const message = `[posthog] api_host resolved to ${host}, which is not this origin (${origin}); capture will not use the proxy`;
  console.error(message);
  phCapture("$exception", { error_name: "posthog_host_mismatch", error_message: message, frame_count: 0, route: pathname });
  return true;
}

/**
 * Which build this event came from, as a value a PostHog query can group by. Same source as /api/version:
 * next.config.mjs inlines NEXT_PUBLIC_CM_BUILD_ID (the first 12 hex of sha256(commit)) and NEXT_PUBLIC_CM_COMMIT
 * at build time, so this needs no request and no dependency. Falls back to the commit when a build carries no id,
 * and to "unknown" when it carries neither (local dev, preview without the variable): a missing value degrades,
 * it never throws.
 */
export function getBuildId(): string {
  const id = (process.env.NEXT_PUBLIC_CM_BUILD_ID || "").trim();
  if (id) return id;
  return (process.env.NEXT_PUBLIC_CM_COMMIT || "").trim() || "unknown";
}

/**
 * True when a capture right now would actually be recorded: consent exists and a key is configured. Callers
 * that spend a once-only claim (a sign-in, a signup) check this first, so a moment that cannot be sent is not
 * consumed and a later one can still record it.
 */
export function analyticsAllowed(): boolean {
  try {
    return Boolean(getPostHogKey()) && readCookieConsent();
  } catch {
    return false;
  }
}

/** Resolve-only sleep; exempt from the lifecycle guard (no captured component callbacks). */
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Resolves after window load, then at idle (with a bounded fallback so it always resolves).
 * Uses no unpaired timers or listeners, so the lifecycle-cleanup guard has nothing to pair here.
 */
export async function afterLoadAndIdle(): Promise<void> {
  if (document.readyState !== "complete") {
    await new Promise<void>((resolve) =>
      window.addEventListener("load", () => resolve(), { once: true }),
    );
  }
  try {
    if ("requestIdleCallback" in window) {
      await new Promise<void>((resolve) =>
        (window as any).requestIdleCallback(() => resolve(), { timeout: 2000 }),
      );
    } else {
      await sleep(200);
    }
  } catch {
    await sleep(200);
  }
}

async function loadAndInit(disableRecordingForInternalEmail: boolean): Promise<PostHog | null> {
  try {
    // Slim build: no bundled replay / surveys / toolbar / experiments code. Autocapture and the
    // session-replay class are added back; the replay class lazy-loads recorder.js from the
    // PostHog CDN at runtime, so the recorder still never lands in our bundle.
    const [{ default: posthog }, { AnalyticsExtensions, SessionReplayExtensions }] = await Promise.all([
      import("posthog-js/dist/module.slim"),
      import("posthog-js/dist/extension-bundles"),
    ]);
    const config: Partial<PostHogConfig> = {
      api_host: (() => {
        const host = getPostHogHost();
        warnIfHostIsNotThisOrigin(host);
        return host;
      })(),
      autocapture: true,
      // Pageviews are captured manually on app-router route changes (see PostHogProvider);
      // the library's own history listener would double-count hash/filter URL updates.
      capture_pageview: false,
      // Web vitals (owner, 18 Dec 2026): LCP, CLS, FCP and INP per pageview. They were never captured - the project has
      // no $web_vitals events at all - so a slow load and a bounce were indistinguishable. Costs nothing at our volume
      // (exceptions and performance ride their own allowances), and adds no request of ours: the library sends them.
      capture_performance: true,
      capture_pageleave: true,
      // Session replay (owner, 2 Dec): ON, consent-gated by init timing. Console logs are never
      // recorded. Every input value stays masked (maskAllInputs) and text is masked per container:
      // personal surfaces carry data-ph-mask, so resume/profile/contact text is masked while labels,
      // filters and buttons stay readable (owner, 17 Dec). See REPLAY_MASK_TEXT_SELECTOR for the
      // policy and the exact surfaces. Elements can opt into blocking with ph-block/data-ph-block.
      // A browser carrying the internal marker or a known internal email never starts recording: both are decided before
      // the recorder is constructed. Ordinary visitors are unaffected, and the email itself is never sent.
      disable_session_recording:
        !SESSION_RECORDING_ENABLED || disableRecordingForInternalEmail || isInternalSessionMarked(),
      enable_recording_console_log: false,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: REPLAY_MASK_TEXT_SELECTOR,
        blockSelector: REPLAY_BLOCK_SELECTOR,
      },
      __extensionClasses: {
        autocapture: AnalyticsExtensions.autocapture,
        // The slim build creates the recorder ONLY when the class is passed explicitly.
        sessionRecording: SessionReplayExtensions.sessionRecording,
      },
    };
    posthog.init(getPostHogKey(), config);
    // Every event from this build names it (see getBuildId), so a read can place an event on a build without
    // guessing from timestamps. Its own try/catch: a failure here must not lose the initialized client.
    try {
      posthog.register({ build: getBuildId() });
    } catch {
      // fail-open
    }
    // Internal-traffic marker (owner, 17 Dec): a browser carrying cm_internal=1 is one of our QA lanes, so this
    // session is flagged from its first event, signed out included - the signed-out surfaces (landing, /pricing,
    // the paywall, /signup, /demo) were previously counted as customer traffic. Person property here for the
    // project's internal/test cohort; phCapture also puts it on each event for reads that never identify.
    try {
      if (isInternalSessionMarked()) posthog.setPersonProperties({ $internal_or_test_user: true });
    } catch {
      // fail-open: an unmarked session is what we had before, never a broken page
    }
    return posthog;
  } catch {
    return null;
  }
}

/**
 * Initialize PostHog exactly once, only with consent and a configured key, and only after window
 * load + idle so it can never compete with first paint or LCP. Returns the client, or null when
 * analytics stays off.
 */
export async function initPostHog(): Promise<PostHog | null> {
  if (typeof window === "undefined") return null;
  if (client) return client;
  if (!getPostHogKey()) return null;
  if (!readCookieConsent()) return null;
  if (!initPromise) {
    initPromise = (async () => {
      await afterLoadAndIdle();
      // Known internal accounts are checked from the readable auth cookie before the recorder is constructed.
      // Missing or malformed cookies return null immediately, so they neither throw nor hold up normal init.
      let disableRecordingForInternalEmail = false;
      try {
        const email = readCookieUserEmail(document.cookie);
        if (email) {
          disableRecordingForInternalEmail =
            (await internalTrafficProperties(email)).$internal_or_test_user === true;
        }
      } catch {
        // Fail open for analytics init; the post-auth stop remains the second layer.
      }
      const ph = await loadAndInit(disableRecordingForInternalEmail);
      if (ph) {
        client = ph;
        if (pendingIdentify) {
          const pending = pendingIdentify;
          pendingIdentify = null;
          phIdentify(pending.userId, pending.properties);
        }
        if (pendingRegister) {
          const props = pendingRegister;
          pendingRegister = null;
          phRegister(props);
        }
        const queued = preInitQueue;
        preInitQueue = [];
        for (const q of queued) phCapture(q.event, q.properties);
      } else {
        initPromise = null;
      }
      return client;
    })().catch(() => {
      initPromise = null;
      return null;
    });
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

/**
 * Capture one event. No-op without consent or on the server. Before the idle-time init completes,
 * events queue (bounded) instead of forcing the library into the critical path.
 */
export function phCapture(event: string, properties?: Record<string, unknown>): void {
  try {
    if (!readCookieConsent()) return;
    const marked = internalSessionProperties();
    const payload = Object.keys(marked).length ? { ...properties, ...marked } : properties;
    if (!canCapture()) {
      // Start init if nothing has asked for it yet, then queue. Before this, an event fired before the provider
      // mounted (which waits for window load plus idle) was DROPPED rather than queued, because the queue was only
      // used when init was already in flight - measured 15 Dec on the live build: feed_impression fires when the
      // first card paints at 2.5-3.2s, the provider mounts at 2.8-4.8s, and no ingest request ever appeared for the
      // event. Asking for init here does not put the library in the critical path: initPostHog awaits load and idle
      // itself before importing anything, so this records the intent and returns.
      if (!initPromise) void initPostHog();
      preInitQueue.push({ event, properties: payload });
      if (preInitQueue.length > PRE_INIT_QUEUE_LIMIT) preInitQueue.shift();
      return;
    }
    client!.capture(event, payload);
  } catch {
    // fail-open
  }
}

/**
 * Identify the signed-in user by Supabase user id only (no email/PII). `properties` are person properties
 * decided in the browser (see internalTrafficProperties); they are never the address itself.
 */
export function phIdentify(userId: string, properties?: Record<string, unknown>): void {
  try {
    if (!userId || !readCookieConsent()) return;
    if (!canCapture()) {
      // Ask for init, then queue - the same rule phCapture follows (1 Jan 2027). Before this, an identify that
      // arrived before anything had asked for the library was DROPPED: `pendingIdentify` was only set when an init
      // was already in flight. That is the ordinary shape of a page load with a session in hand - the auth listener
      // fires INITIAL_SESSION as soon as it resolves, and the provider only asks for the library on load plus idle -
      // so a signed-in reader could go unidentified for the whole page. A server-side payment_completed carrying the
      // Supabase user id then lands on a person of its own, and a funnel ending at that event counts nobody.
      if (!initPromise) void initPostHog();
      pendingIdentify = { userId, properties };
      return;
    }
    if (properties && Object.keys(properties).length > 0) client!.identify(userId, properties);
    else client!.identify(userId);
  } catch {
    // fail-open
  }
}

/**
 * Stop recording this page's session, and keep it stopped for the rest of the page's life. The cookie path is
 * decided at init, but an address can only be judged after the session identifies, by which point the recorder
 * is already running: this is the lever for that case. Safe to call when nothing is recording, and fail-open -
 * a recording that keeps running must never break the page.
 */
export function phStopSessionRecording(): void {
  try {
    client?.stopSessionRecording?.();
  } catch {
    // fail-open
  }
}

/**
 * Register session-wide properties so every later event in the session carries them. Used for the campaign
 * attribution the visitor arrived with (see src/lib/analytics/utm.ts): posthog-js parses campaign params from
 * the live URL at init, which misses a UTM folded into a returnTo= redirect or one the visitor navigated away
 * from before init completed. Consent-gated and fail-open like the rest of this module.
 */
export function phRegister(properties: Record<string, unknown>): void {
  try {
    if (!readCookieConsent()) return;
    if (!canCapture()) {
      if (initPromise) pendingRegister = { ...(pendingRegister || {}), ...properties };
      return;
    }
    client!.register(properties);
  } catch {
    // fail-open
  }
}

/**
 * PostHog's own internal-traffic marker, set as a person property at identify for accounts that are ours
 * rather than customers.
 *
 * Internal traffic is excluded on the PostHog side through a cohort, but this app identifies by Supabase user id
 * only, so no person carries an email and a cohort cannot match one. The decision therefore has to happen at
 * identify, in the browser. The address itself never leaves the app: only the boolean does.
 *
 * The domain list is readable on purpose: a domain is public, and an address on it is judged by its domain.
 * Addresses that are ours but not on that domain are compared by SHA-256 digest of the trimmed, lowercased
 * address, so this client module never carries one in plaintext: reading the bundle shows only that some
 * address hashes to a value, not which address. WebCrypto's digest is async, so this check is async too. On a
 * page without `crypto.subtle` (this app is served over https, where it always exists) nothing is marked
 * internal: an unavailable digest never turns into an internal classification.
 */
// Two more domains are ours by construction and can hold no customer: example.org is IANA's reserved
// documentation domain (the QA accounts are instinct.qa.<timestamp>@example.org, a fresh one per run), and
// mail.instinct.com is the mailbox our agents create test accounts on. Both are judged by domain so the list
// does not grow by one address per test run.
const INTERNAL_EMAIL_DOMAINS = ["careermonke.com", "example.org", "mail.instinct.com"];
const INTERNAL_EMAIL_SHA256 = ["257b7dd7d2470238848cf32921d94331a57bd6400daa4e14cbf13613b701f78a"];

async function sha256Hex(value: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

export async function internalTrafficProperties(
  email: string | null | undefined,
): Promise<Record<string, boolean>> {
  const value = (email || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return {};
  const domain = value.slice(at + 1);
  if (INTERNAL_EMAIL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
    return { $internal_or_test_user: true };
  }
  const digest = await sha256Hex(value);
  if (digest && INTERNAL_EMAIL_SHA256.includes(digest)) return { $internal_or_test_user: true };
  // A plus-alias (name+tag@domain) is delivered to the same mailbox as name@domain, and our test accounts are
  // created that way one per QA run, so the alias is judged by the mailbox it reaches. A tag on an address that
  // is not ours stays not-ours.
  const plus = value.indexOf("+");
  if (plus > 0 && plus < at) {
    const aliasDigest = await sha256Hex(value.slice(0, plus) + value.slice(at));
    if (aliasDigest && INTERNAL_EMAIL_SHA256.includes(aliasDigest)) return { $internal_or_test_user: true };
  }
  return {};
}

/**
 * Ask the server whether this session is one of ours, for the addresses the browser cannot know: the rest of the
 * list is server-side only, so it never enters the bundle. Consent-gated like everything else here, and fail-open:
 * without consent nothing is sent, and any failure is "not internal" rather than a broken sign-in.
 */
export async function internalSessionIsInternal(): Promise<boolean> {
  try {
    if (!readCookieConsent()) return false;
    const res = await fetch("/api/analytics/internal-user", { credentials: "same-origin", cache: "no-store" });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.internal === true;
  } catch {
    return false;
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
