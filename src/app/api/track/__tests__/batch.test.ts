import { describe, it, expect, vi, beforeEach } from "vitest";

// Owner, 11 Dec: the client now sends one /api/track request per page load, carrying the page view and every
// web-vitals metric. The batch path must apply exactly the same rules to each event as a lone body did.

const h = vi.hoisted(() => ({
  pageViews: [] as any[],
  vitals: [] as any[],
  rateLimitCalls: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined, ctx: { waitUntil: (p: Promise<unknown>) => { void p; } } }) }));
vi.mock("@/lib/admin/analytics", () => ({ recordPageView: async (row: any) => { h.pageViews.push(row); } }));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  TRACK_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  // The route reads the client bucket and the per-address ceiling now (see trackBucketKey). Both are mocked wide open
  // here: these tests are about the batch shape, not the limiter, and one of them counts the limiter's calls.
  TRACK_CLIENT_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  TRACK_IP_CEILING_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  TRACK_UNIDENTIFIED_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  trackRateLimitStore: {},
  checkSharedRateLimit: async () => { h.rateLimitCalls++; return { allowed: true }; },
}));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "203.0.113.9",
  checkRateLimit: () => ({ allowed: true }),
  getSupabaseAdminClient: () => ({ from: (t: string) => ({ insert: async (row: any) => { if (t === "web_vitals") h.vitals.push(row); return { error: null }; } }) }),
}));

import { POST } from "@/app/api/track/route";

const post = (body: any) =>
  POST(new Request("http://localhost:3000/api/track", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  }));

beforeEach(() => { h.pageViews = []; h.vitals = []; h.rateLimitCalls = 0; });

describe("/api/track batched page load", () => {
  it("processes a page view and five vitals from one request, rate limiting once", async () => {
    const res = await post({
      events: [
        { path: "/jobs", referrer: null },
        ...["LCP", "INP", "CLS", "TTFB", "FCP"].map((name) => ({
          eventType: "web-vitals", path: "/jobs", metric: { name, value: 12.5, rating: "good", navigationType: "navigate" },
        })),
      ],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, processed: 6 });
    expect(h.pageViews.length).toBe(1);
    expect(h.vitals.map((v) => v.name).sort()).toEqual(["CLS", "FCP", "INP", "LCP", "TTFB"]);
    expect(h.rateLimitCalls).toBe(1);
  });

  it("drops an invalid event without losing the rest of the batch", async () => {
    const res = await post({
      events: [
        { eventType: "web-vitals", path: "/jobs", metric: { name: "NOT_A_METRIC", value: 1 } },
        { eventType: "web-vitals", path: "/jobs", metric: { name: "LCP", value: 10 } },
      ],
    });
    expect(res.status).toBe(200);
    expect(h.vitals.map((v) => v.name)).toEqual(["LCP"]);
  });

  // One rate-limit unit buys one body, not a tree of bodies. A nested envelope re-entered the batch path and each
  // level got its own MAX_TRACK_BATCH_EVENTS, so { events: [ { events: [10 page views] } ] } wrote 10 page views for
  // a single rate-limit unit. Rejecting the nested shape is the only bound that holds at any depth: a cap per level
  // still multiplies by the nesting depth.
  it("does not treat a nested events envelope as a batch", async () => {
    const leaf = Array.from({ length: 10 }, () => ({ path: "/jobs", referrer: null }));
    const res = await post({ events: [{ events: leaf }] });
    // 25 is MAX_TRACK_BATCH_EVENTS: a nested body may never write more than one flat batch, and today it writes none.
    expect(h.pageViews.length).toBeLessThanOrEqual(25);
    expect(h.pageViews.length).toBe(0);
    expect(h.rateLimitCalls).toBe(1);
    expect(res.status).toBe(400);
  });

  it("still accepts a single event body exactly as before", async () => {
    const res = await post({ path: "/jobs", referrer: null });
    expect(res.status).toBe(200);
    expect(h.pageViews.length).toBe(1);
  });
});
