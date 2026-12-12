// @vitest-environment jsdom
// Owner, 11 Dec: a Pro /jobs load issued FIVE /api/track requests, each taking 8.0-8.7s, and /api/jobs/pro did not
// fire until 24.2s. Five requests held every connection slot the browser gives one origin, so the feed waited behind
// analytics. The budget: the page view and the metrics that land inside the coalescing window travel in one request,
// and nothing goes out before the feed. Later metrics open their own window, which is why this is not "one per load".
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => {
  // Read by the queue at module load, so it has to be set before the imports below run.
  process.env.NEXT_PUBLIC_TRACK_FLUSH_MS = "300";
  return {
    vitals: [] as Array<(m: any) => void>,
    trackCalls: [] as Array<{ url: string; body: any }>,
  };
});

vi.mock("next/navigation", () => ({
  usePathname: () => "/jobs",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("next/web-vitals", () => ({
  useReportWebVitals: (cb: (m: any) => void) => { h.vitals.push(cb); },
}));
vi.mock("@/lib/analytics/cookieConsent", () => ({ readCookieConsent: () => true }));
vi.mock("@/lib/analytics/utm", () => ({ captureAttribution: () => {} }));
vi.mock("@/lib/analytics/trackAuth", () => ({ readClientSession: () => ({ userId: "fx-user", accessToken: "fx-token" }) }));
vi.mock("@/components/CookieNotice", () => ({ COOKIE_CONSENT_EVENT: "cm_cookie_consent_updated" }));

import PageViewTracker from "@/components/analytics/PageViewTracker";
import WebVitalsTracker from "@/components/analytics/WebVitalsTracker";

const METRICS = ["LCP", "INP", "CLS", "TTFB", "FCP"];

beforeEach(() => {
  h.vitals = [];
  h.trackCalls = [];
  const record = (url: string, init?: any) => {
    let body: any = null;
    try { body = init?.body ? JSON.parse(String(init.body)) : null; } catch { body = String(init?.body ?? ""); }
    h.trackCalls.push({ url, body });
  };
  globalThis.fetch = vi.fn(async (input: any, init?: any) => {
    record(String(input), init);
    return new Response(null, { status: 204 });
  }) as any;
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: (url: string, blob: any) => { record(url, { body: blob }); return true; },
  });
});

afterEach(() => { cleanup(); });

describe("analytics call budget on one page load", () => {
  it("a /jobs load issues ONE /api/track request, carrying the page view and every vitals metric", async () => {
    render(<><PageViewTracker /><WebVitalsTracker /></>);
    // Five metrics, the way a real load reports them.
    for (const name of METRICS) {
      for (const cb of h.vitals) cb({ id: `wv-${name}`, name, value: 12.5, rating: "good", navigationType: "navigate" });
    }
    // Let the coalescing window close (the page view lands at ~100ms, inside the 300ms window).
    await new Promise((r) => setTimeout(r, 700));

    const track = h.trackCalls.filter((c) => c.url === "/api/track");
    expect(track.length, `track calls: ${JSON.stringify(track.map((t) => t.body))}`).toBe(1);
    const body = track[0].body;
    const events = Array.isArray(body?.events) ? body.events : [body];
    // The single request still carries the page view and all five metrics: batching is not dropping.
    expect(events.some((e: any) => e && (e.eventType === "page-view" || e.path === "/jobs"))).toBe(true);
    const names = events.filter((e: any) => e?.eventType === "web-vitals").map((e: any) => e?.metric?.name);
    expect(names.sort()).toEqual([...METRICS].sort());
  });
});
