/**
 * The mint's stage timings.
 *
 * The 25.5s hang on 20 Dec 2026 could not be attributed from outside: the route answered nothing for the whole call,
 * so there was no header to read. These cells pin that every answer - the normal mint and the deadline's 503 - carries
 * `Server-Timing` with the stages named, so the next occurrence says which stage hung instead of costing an evening.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const state = vi.hoisted(() => ({
  /** "hang" makes the shared rate-limit store never answer, which is the bug the store budget exists for. */
  shared: "ok" as "ok" | "hang",
  /** "hang" makes the in-memory limiter never answer, which is the only way to outlive the request deadline. */
  local: "ok" as "ok" | "hang",
  localCalls: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  searchRateLimitStore: {},
  checkSharedRateLimit: () =>
    state.shared === "hang"
      ? new Promise(() => {})
      : Promise.resolve({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }),
}));

vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    // Read the host environment from process.env only: this file sets it per test, and the real resolver's Cloudflare
    // branch is covered by the route's own tests.
    getRuntimeEnv: (name: string) => process.env[name] ?? null,
    getSupabaseAdminClient: () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
    checkRateLimit: () => {
      state.localCalls += 1;
      return state.local === "hang"
        ? new Promise(() => {})
        : { allowed: true, retryAfter: 0, currentCount: 1 };
    },
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }),
}));

const { POST } = await import("../route");

const SOURCE = readFileSync(join(process.cwd(), "src/app/api/jobs/demo/session/route.ts"), "utf8");

function guestRequest() {
  return new Request("https://careermonke.com/api/jobs/demo/session", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://careermonke.com" },
    body: JSON.stringify({ category: "engineering" }),
  });
}

beforeEach(() => {
  // The mint needs a signing secret and the funnel on, and both read the host environment.
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NEXT_PUBLIC_GUEST_DEMO_ENABLED = "1";
  state.shared = "ok";
  state.local = "ok";
  state.localCalls = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the mint's Server-Timing", () => {
  it("names every stage of a guest mint, and the request's own total", async () => {
    const response = await POST(guestRequest());
    expect(response.status).toBe(200);
    const header = response.headers.get("server-timing") || "";
    expect(header).toMatch(/rl;dur=\d+/);
    expect(header).toMatch(/auth;dur=\d+/);
    expect(header).toMatch(/mint;dur=\d+/);
    expect(header).toMatch(/total;dur=\d+/);
    expect(header.trim().endsWith("total;dur=" + header.split("total;dur=")[1])).toBe(true);
  });

  it("still says how long it took when the deadline answers", async () => {
    vi.useFakeTimers();
    state.shared = "hang";
    state.local = "hang";
    const pending = POST(guestRequest());
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(1000);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(response.headers.get("server-timing") || "").toMatch(/total;dur=\d+/);
  });

  it("writes the header after the deadline call, so no answer can leave without it", () => {
    const wrapper = SOURCE.slice(SOURCE.indexOf("export async function POST"));
    expect(wrapper).toMatch(/headers\.set\("server-timing"/);
    expect(wrapper).toMatch(/return new Response\(response\.body, \{ status: response\.status, headers \}\)/);
  });
});
