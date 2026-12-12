// GET /api/analytics/internal-user: answers only for the caller's own session, never returns an address, and never
// fails a sign-in (every error is "not internal").
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  user: null as null | { id: string; email?: string },
  isInternal: false as boolean,
  limited: false,
}));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimit: async () => (m.limited ? { allowed: false, retryAfter: 3 } : { allowed: true, retryAfter: 0 }),
  TRACK_RATE_LIMIT: { maxRequests: 100, windowSeconds: 60 },
  trackRateLimitStore: {},
}));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "1.1.1.1",
  checkRateLimit: () => ({ allowed: true }),
  getSupabaseAdminClient: () => ({
    auth: {
      getUser: async (t: string) =>
        t === "good" && m.user ? { data: { user: m.user }, error: null } : { data: { user: null }, error: { message: "bad" } },
    },
  }),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));
vi.mock("@/lib/analytics/internalUsers.server", () => ({ isInternalEmail: async () => m.isInternal }));

import { GET } from "../route";

const get = (token: string | null = "good") =>
  GET(new Request("http://localhost/api/analytics/internal-user", { headers: token ? { Authorization: `Bearer ${token}` } : {} }));

describe("GET /api/analytics/internal-user", () => {
  beforeEach(() => {
    m.user = { id: "u1", email: "someone@example.com" };
    m.isInternal = false;
    m.limited = false;
  });

  it("says internal for an internal session, and returns no address", async () => {
    m.isInternal = true;
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ internal: true });
    expect(JSON.stringify(body)).not.toContain("@");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("says not internal for a customer", async () => {
    const res = await get();
    expect(await res.json()).toEqual({ internal: false });
  });

  it("says not internal without a session, with a forged token, or when the session has no address", async () => {
    expect(await (await get(null)).json()).toEqual({ internal: false });
    expect(await (await get("forged")).json()).toEqual({ internal: false });
    m.user = { id: "u2" };
    expect(await (await get()).json()).toEqual({ internal: false });
  });

  it("rate-limits before it spends a session lookup", async () => {
    m.limited = true;
    const res = await get();
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("3");
  });
});
