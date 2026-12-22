/**
 * The mint's two budgets.
 *
 * Measured live on 20 Dec 2026: a guest's `/api/jobs/demo/session` call hung for 25,555ms and the page showed its
 * "could not load" line with nothing on it; pressing Try again answered in 747ms. The hung call is the shared
 * rate-limit RPC, and before this the route had no timeout anywhere on its path - so the funnel's first screen could
 * sit open until the platform killed the request.
 *
 * These cells pin both budgets: the store's, which hands the mint to the in-memory limiter rather than waiting, and
 * the request's, which answers the page's retryable 503 rather than nothing at all. A fake clock drives them, because
 * the failure they describe is a wait, not a value.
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
  vi.useFakeTimers();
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

describe("the guest mint's rate-limit budget", () => {
  it("mints from the in-memory limiter when the store never answers", async () => {
      state.shared = "hang";
    const pending = POST(guestRequest());
    // Past the store's budget (2000ms), not past the request's (3000ms): the mint must still land.
    await vi.advanceTimersByTimeAsync(2000);
    const response = await pending;
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(typeof body.token).toBe("string");
    expect(body.token.split(".")).toHaveLength(2);
    // The fallback is the limiter, not an unconditional allow: the local store was actually asked.
    expect(state.localCalls).toBeGreaterThan(0);
  });
});

describe("the guest mint's request deadline", () => {
  it("answers 503 retryable instead of hanging when the mint outlives its budget", async () => {
    state.shared = "hang";
    state.local = "hang";
    const pending = POST(guestRequest());
    await vi.advanceTimersByTimeAsync(2000); // store budget expires, hands over to the local limiter
    await vi.advanceTimersByTimeAsync(1000); // request deadline expires while that limiter is still stuck
    const response = await pending;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "demo_slow", retryable: true });
  });

  it("keeps the whole mint behind the deadline, and the expiry is the retryable 503", () => {
    // Source contract: the wrapper is what makes the two cells above reachable, and a later edit that moves the
    // handler out from under it would leave them green while the route hung again.
    expect(SOURCE).toMatch(
      /withResponseDeadline<Response>\(\s*\(\)\s*=>\s*mintSession\(request, timings\),\s*DEMO_MINT_DEADLINE_MS,/
    );
    expect(SOURCE).toMatch(/error: "demo_slow", retryable: true/);
  });
});
