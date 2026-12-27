// Owner 10 Dec: /api/track returned 429 three to four times per page load because the limit was keyed on the
// client IP alone, so one address shared five page loads a minute. It now keys on the client - a hash of the
// session JWT when there is one, the IP only when there is not - with an address ceiling above it.
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  checks: [] as { key: string; max: number }[],
  denyFromCall: null as number | null,
  ip: "203.0.113.9",
}));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  TRACK_RATE_LIMIT: { maxRequests: 30, windowSeconds: 60 },
  TRACK_CLIENT_RATE_LIMIT: { maxRequests: 120, windowSeconds: 60 },
  TRACK_IP_CEILING_RATE_LIMIT: { maxRequests: 600, windowSeconds: 60 },
  TRACK_UNIDENTIFIED_RATE_LIMIT: { maxRequests: 120, windowSeconds: 60 },
  trackRateLimitStore: new Map(),
  checkSharedRateLimit: async (key: string, max: number) => {
    h.checks.push({ key, max });
    if (h.denyFromCall !== null && h.checks.length >= h.denyFromCall) {
      return { allowed: false, retryAfter: 42, currentCount: max, source: "shared" };
    }
    return { allowed: true, retryAfter: 0, currentCount: 1, source: "shared" };
  },
}));
vi.mock("@/lib/admin/analytics", () => ({ recordPageView: async () => {} }));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => h.ip,
  checkRateLimit: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
  getSupabaseAdminClient: () => ({}),
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => {
    throw new Error("no request context in test");
  },
}));

import { POST } from "@/app/api/track/route";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJl";
const GUEST_IP = "203.0.113.9";

function pageView(headers: Record<string, string>) {
  return new Request("http://localhost:3000/api/track", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ path: "/jobs", referrer: null }),
  });
}

function webVital(name: string, headers: Record<string, string>) {
  return new Request("http://localhost:3000/api/track", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ eventType: "web-vitals", path: "/jobs", metric: { name, value: 1.5, rating: "good" } }),
  });
}

beforeEach(() => {
  h.checks = [];
  h.denyFromCall = null;
  h.ip = GUEST_IP;
});

describe("/api/track rate limit key", () => {
  it("puts a signed-in page load and its five web vitals in one client bucket, never the IP bucket", async () => {
    const headers = { authorization: `Bearer ${JWT}` };
    const responses = await Promise.all([
      POST(pageView(headers)),
      ...["LCP", "INP", "CLS", "TTFB", "FCP"].map((m) => POST(webVital(m, headers))),
    ]);

    expect(responses.every((r) => r.status === 200)).toBe(true);

    const clientKeys = h.checks.filter((c) => c.key.startsWith("track:client:")).map((c) => c.key);
    expect(clientKeys).toHaveLength(6);
    expect(new Set(clientKeys).size).toBe(1);
    // The hash is a hash: the raw token never reaches the rate-limit table.
    expect(clientKeys[0]).not.toContain(JWT);

    // Six page-load requests must not land in the guest bucket for the address.
    expect(h.checks.some((c) => c.key === `track:ip:${GUEST_IP}`)).toBe(false);
    // The address ceiling is still paid, and it is a separate key space from the guest bucket.
    const ceiling = h.checks.filter((c) => c.key === `track:ip-ceiling:${GUEST_IP}`);
    expect(ceiling).toHaveLength(6);
    expect(ceiling.every((c) => c.max === 600)).toBe(true);
    expect(h.checks.filter((c) => c.key.startsWith("track:client:")).every((c) => c.max === 120)).toBe(true);
  });

  it("keys a web-vitals beacon on the session cookie, which is all a beacon can carry", async () => {
    const cookie = `sb-abcdefgh-auth-token=${encodeURIComponent(JSON.stringify({ access_token: JWT }))}`;
    const res = await POST(webVital("LCP", { cookie }));
    expect(res.status).toBe(200);
    expect(h.checks[0].key.startsWith("track:client:")).toBe(true);
    expect(h.checks.some((c) => c.key === `track:ip:${GUEST_IP}`)).toBe(false);
  });

  it("falls back to the address when there is no token and no cookie", async () => {
    const res = await POST(pageView({}));
    expect(res.status).toBe(200);
    expect(h.checks).toEqual([{ key: `track:ip:${GUEST_IP}`, max: 120 }]);
  });

  it("still answers a real burst with 429 and Retry-After", async () => {
    h.denyFromCall = 1;
    const res = await POST(pageView({ authorization: `Bearer ${JWT}` }));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    // Rejected on the client bucket, before the ceiling and before the body was parsed.
    expect(h.checks).toHaveLength(1);
  });

  it("gives a request with no client IP header its own bucket instead of pooling everyone", async () => {
    h.ip = "anonymous-client";
    const res = await POST(pageView({}));
    expect(res.status).toBe(200);
    expect(h.checks[0].key).toBe("track:unidentified");
    expect(h.checks.some((c) => c.key === `track:ip:${GUEST_IP}`)).toBe(false);
  });
});
