// @vitest-environment jsdom
// Owner, 21 Dec: onboarding_started is emitted at mount and phCapture drops without consent, so a reader who
// answers the banner after the page mounts was never counted. The held arrival is flushed on the answer, and the
// tests below hold the two conditions: nothing before consent, exactly one after.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
const fn = vi.hoisted(() => ({ hasAnalyticsConsent: vi.fn(() => false), trackFunnelEvent: vi.fn() }));

vi.mock("@/lib/analytics/posthog", () => ph);
vi.mock("@/lib/analytics/funnel", () => fn);
vi.mock("@/components/CookieNotice", () => ({ COOKIE_CONSENT_EVENT: "cm_cookie_consent_updated" }));

import {
  clearPendingOnboardingStart,
  markOnboardingStartPending,
  watchOnboardingStartConsent,
} from "@/lib/analytics/onboardingStartFlush";

const CONSENT_EVENT = "cm_cookie_consent_updated";
const answer = () => window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: { height: 0, visible: false } }));
const visibility = () => window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: { height: 120, visible: true } }));

// The listener is registered for every cell, as the page registers it on mount. Without it the two "nothing before
// consent" cells passed because no listener existed at all, and the two send cells could never see a flush.
let stopWatching: (() => void) | null = null;

beforeEach(() => {
  ph.phCapture.mockReset();
  fn.trackFunnelEvent.mockReset();
  fn.hasAnalyticsConsent.mockReturnValue(false);
  clearPendingOnboardingStart();
  stopWatching = watchOnboardingStartConsent();
});
afterEach(() => {
  // First, on purpose: a cell that throws while fake timers are installed still restores real time here. Last, it
  // would be skipped by the same throw it exists to survive.
  vi.useRealTimers();
  stopWatching?.();
  stopWatching = null;
  clearPendingOnboardingStart();
});

describe("the held onboarding arrival", () => {
  it("sends nothing at all before the banner is answered", () => {
    markOnboardingStartPending("/onboarding");
    answer();
    expect(ph.phCapture).not.toHaveBeenCalled();
    expect(fn.trackFunnelEvent).not.toHaveBeenCalled();
  });

  it("does not send on the banner's visibility variant", () => {
    markOnboardingStartPending("/onboarding");
    // The banner appearing is not an answer. A later refactor that trusts the event instead of the stored
    // consent would send here, which is exactly what this asserts against.
    visibility();
    expect(ph.phCapture).not.toHaveBeenCalled();
  });

  // THE ANCHOR. Five cells in this file assert that something did not happen, and they are only worth something
  // because this one proves the same harness can send. Do not delete it and do not weaken its payload assertions.
  // Without a real send to lean on, every negative here passes for the wrong reason - which is exactly how this file
  // shipped vacuous the first time.
  it("sends exactly one event, with the arrival time, when consent arrives", () => {
    const arrival = new Date("2026-12-21T10:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(arrival);
    markOnboardingStartPending("/onboarding");
    fn.hasAnalyticsConsent.mockReturnValue(true);
    answer();
    vi.useRealTimers();

    expect(ph.phCapture).toHaveBeenCalledTimes(1);
    const [event, props] = ph.phCapture.mock.calls[0];
    expect(event).toBe("onboarding_started");
    // The flushed event carries the arrival time, not the moment the banner was answered.
    expect(props.timestamp).toEqual(arrival);
    expect(fn.trackFunnelEvent).toHaveBeenCalledTimes(1);
    expect(fn.trackFunnelEvent.mock.calls[0][1]).toEqual({
      path: "/onboarding",
      metadata: { arrival_at: arrival.toISOString() },
    });
  });

  it("sends once even when the consent event fires twice", () => {
    markOnboardingStartPending("/onboarding");
    fn.hasAnalyticsConsent.mockReturnValue(true);
    answer();
    answer();
    expect(ph.phCapture).toHaveBeenCalledTimes(1);
  });

  it("drops an arrival from an earlier visit", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-20T10:00:00.000Z"));
    markOnboardingStartPending("/onboarding");
    vi.setSystemTime(new Date("2026-12-21T10:00:00.000Z"));
    fn.hasAnalyticsConsent.mockReturnValue(true);
    answer();
    vi.useRealTimers();
    expect(ph.phCapture).not.toHaveBeenCalled();
  });

  it("drops the held arrival when the page unmounts", () => {
    markOnboardingStartPending("/onboarding");
    stopWatching?.();
    stopWatching = null;
    fn.hasAnalyticsConsent.mockReturnValue(true);
    answer();
    expect(ph.phCapture).not.toHaveBeenCalled();
  });
});
