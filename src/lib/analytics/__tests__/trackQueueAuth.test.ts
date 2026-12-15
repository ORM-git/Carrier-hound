import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner, 11 Dec: the page view stopped sending its own request, so the session token it used to attach has to come from
// the queue at flush time. This is that contract, and it is why trackAuth.test.ts no longer greps PageViewTracker's
// source for a Bearer template.
const h = vi.hoisted(() => ({ token: null as string | null, calls: [] as Array<{ url: string; headers: any; body: any }> }));

vi.mock("@/lib/analytics/trackAuth", () => ({ readClientSession: () => (h.token ? { userId: "u1", accessToken: h.token } : null) }));

import { enqueueTrackEvent, flushTrackEvents, resetTrackQueue } from "@/lib/analytics/trackQueue";

beforeEach(() => {
  h.token = null;
  h.calls = [];
  (globalThis as any).fetch = async (url: any, init?: any) => {
    h.calls.push({ url: String(url), headers: init?.headers ?? {}, body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  };
});
afterEach(() => resetTrackQueue());

describe("track queue auth", () => {
  it("attaches the session token as a Bearer header when one exists", () => {
    h.token = "tok-abc";
    enqueueTrackEvent({ path: "/jobs", referrer: null });
    flushTrackEvents();
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].url).toBe("/api/track");
    expect(h.calls[0].headers.Authorization).toBe("Bearer tok-abc");
    expect(h.calls[0].headers["Content-Type"]).toBe("application/json");
  });

  it("sends no Authorization header when there is no session", () => {
    enqueueTrackEvent({ path: "/jobs", referrer: null });
    flushTrackEvents();
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].headers.Authorization).toBeUndefined();
  });

  it("batches a page view and several metrics into one request, token included", () => {
    h.token = "tok-abc";
    enqueueTrackEvent({ path: "/jobs", referrer: null });
    for (const name of ["LCP", "INP", "CLS"]) {
      enqueueTrackEvent({ eventType: "web-vitals", path: "/jobs", metric: { name, value: 1 } });
    }
    flushTrackEvents();
    expect(h.calls.length).toBe(1);
    expect(Array.isArray(h.calls[0].body.events)).toBe(true);
    expect(h.calls[0].body.events.length).toBe(4);
    expect(h.calls[0].headers.Authorization).toBe("Bearer tok-abc");
  });
});
