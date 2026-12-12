import { describe, it, expect, vi, beforeEach } from "vitest";

// /api/track answers before its analytics write finishes when a Cloudflare request context exists
// (the write runs under ctx.waitUntil). Without a context the write is awaited, as before.

const h = vi.hoisted(() => ({
  release: (() => {}) as () => void,
  started: 0,
  finished: 0,
  waitUntil: [] as Promise<unknown>[],
  haveCtx: true,
}));

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => {
    if (!h.haveCtx) throw new Error("no request context");
    return { env: undefined, ctx: { waitUntil: (p: Promise<unknown>) => { h.waitUntil.push(p); } } };
  },
}));
vi.mock("@/lib/admin/analytics", () => ({
  recordPageView: () => {
    h.started++;
    return new Promise<void>((resolve) => { h.release = () => { h.finished++; resolve(); }; });
  },
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  TRACK_RATE_LIMIT: { limit: 1000, windowMs: 60000 },
  TRACK_CLIENT_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  TRACK_IP_CEILING_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  TRACK_UNIDENTIFIED_RATE_LIMIT: { maxRequests: 1000, windowSeconds: 60 },
  trackRateLimitStore: new Map(),
  checkSharedRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "203.0.113.9",
  checkRateLimit: () => ({ allowed: true }),
  getSupabaseAdminClient: () => ({}),
}));

import { POST } from "@/app/api/track/route";

const req = () =>
  new Request("http://localhost:3000/api/track", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ path: "/jobs", referrer: null }),
  });

beforeEach(() => { h.started = 0; h.finished = 0; h.waitUntil = []; h.haveCtx = true; });

describe("/api/track page view write", () => {
  it("returns before the write finishes when a request context exists", async () => {
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(h.started).toBe(1);
    expect(h.finished).toBe(0);
    expect(h.waitUntil).toHaveLength(1);
    h.release();
    await Promise.all(h.waitUntil);
    expect(h.finished).toBe(1);
  });

  it("awaits the write when there is no request context", async () => {
    h.haveCtx = false;
    const pending = POST(req());
    await new Promise((r) => setTimeout(r, 20));
    expect(h.started).toBe(1);
    h.release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(h.finished).toBe(1);
  });
});
