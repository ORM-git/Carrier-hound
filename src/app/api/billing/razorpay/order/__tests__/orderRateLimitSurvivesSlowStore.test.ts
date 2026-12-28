/**
 * A slow rate-limit store must not refuse a purchase (main, 28 Dec 2026).
 *
 * Measured live: `check_rate_limit` misses its 250 ms budget on every sample (`server-timing: ratelimit;dur=250`, 3 of
 * 3 feed requests at 17:03). This route called `checkSharedRateLimitStrict` with no budget and no fallback, so it took
 * the 250 ms default and failed closed - answering 503 RATE_LIMIT_UNAVAILABLE before any Razorpay order existed. A
 * reader trying to pay saw a broken payment page, caused by a limiter they never reached.
 *
 * The fix is the shape /api/ai shipped the same day (d19a20f8d): while the store cannot answer, this isolate's own
 * counter decides, at the same window and ceiling. These cells assert the options the route actually passes
 * (`orderRateLimitOptions`), and then drive the real strict helper with them against a store that throws - so the
 * claim is about the composed behaviour, not about a string in the file.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

const captured = vi.hoisted(() => ({ events: [] as any[] }));

vi.mock("@/lib/analytics/posthogServer", () => ({
  capturePaymentEvent: async (input: any) => { captured.events.push(input); },
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    from: () => ({ insert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    // Every store call fails: the shape of a limiter that cannot answer.
    rpc: async () => { throw new Error("store is down"); },
  }),
}));

// The options live in a module of their own: Next.js fails the BUILD on an arbitrary export from `route.ts`, which is
// exactly how this card first went red in CI while its cells were green.
import {
  ORDER_LIMIT,
  orderRateLimitOptions,
  billingLimitRpcTimeoutMs,
  _resetOrderRateLimitStore,
} from "@/lib/billing/orderRateLimit";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT } from "@/lib/ai/serviceHandler";

const KEY = "billing_order:user:u-payer";
const opts = (env: Record<string, any> = {}) => orderRateLimitOptions(env, KEY);

beforeAll(() => {
  // A configured store, whose calls fail: that is the live shape (the store is slow or erroring, not absent). With no
  // client at all the helper returns "unavailable" before it consults any fallback, which is a different path.
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
});

beforeEach(() => { _resetOrderRateLimitStore(); captured.events.length = 0; });

describe("the order limiter survives a store that cannot answer", () => {
  it("opts in to the local counter, at the same window and ceiling as the shared call", () => {
    const o = opts();
    expect(o.onStoreUnavailable, "without this the strict default refuses the purchase").toBe("use_local_counter");
    expect(typeof o.localCounter).toBe("function");
    // One set of numbers for both: a fallback at different numbers is a different limit than the one it stands in for.
    expect(o.localCounter!()).toMatchObject({ allowed: true });
    // And the budget travels with the call: the 250 ms shared default is what turned this route into a 503.
    expect(o.timeoutMs, "the route must pass a budget, not inherit the one that caused the outage").toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
    expect(ORDER_LIMIT).toEqual({ maxRequests: 10, windowSeconds: 60 });
  });

  it("proceeds on the local counter instead of the 503", async () => {
    // Red before the fix: { allowed: false, source: "unavailable" }, which the route turned into 503 before any order.
    const r = await checkSharedRateLimitStrict(KEY, ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds, opts());
    expect(r.allowed, JSON.stringify(r)).toBe(true);
    expect(r.source).not.toBe("unavailable");
  });

  it("still refuses at the counter's ceiling - a fallback is not an unmetered allow", async () => {
    for (let i = 0; i < ORDER_LIMIT.maxRequests; i += 1) {
      const r = await checkSharedRateLimitStrict(KEY, ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds, opts());
      expect(r.allowed, `call ${i + 1} of ${ORDER_LIMIT.maxRequests}`).toBe(true);
    }
    const refused = await checkSharedRateLimitStrict(KEY, ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds, opts());
    expect(refused.allowed).toBe(false);
    // A refusal, not an outage: the route's 429 path, never its 503 one.
    expect(refused.source).not.toBe("unavailable");
  });

  it("and the strict default is still fail-closed for a caller that does not opt in", async () => {
    // The guard on the whole card: the fallback is this route's choice, not a change to the shared helper.
    const strict = await checkSharedRateLimitStrict("guard:no-opt-in", ORDER_LIMIT.maxRequests, ORDER_LIMIT.windowSeconds, { timeoutMs: 50 });
    expect(strict.allowed).toBe(false);
    expect(strict.source).toBe("unavailable");
  });

  it("waits the AI path's budget, not the 250 ms default that caused the outage", () => {
    // 250 ms is smaller than the RPC it times (measured 1440 ms warm); the fix that shipped for /api/ai set 2000 ms.
    expect(billingLimitRpcTimeoutMs(undefined)).toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
    expect(billingLimitRpcTimeoutMs({ BILLING_LIMIT_RPC_TIMEOUT_MS: "3000" })).toBe(3000);
    expect(billingLimitRpcTimeoutMs({ AI_LIMIT_RPC_TIMEOUT_MS: "2500" })).toBe(2500);
  });
});

/**
 * The rule this card learned the hard way (28 Dec 2026): Next.js treats `route.ts` as the route contract and fails the
 * BUILD on any export it does not know, so a helper exported from the handler passes every unit cell and still reds
 * CI. The options live in `@/lib/billing/orderRateLimit` for that reason, and this cell is what stops the next helper
 * from being parked back on the handler.
 */
describe("the route file exports only what the framework knows", () => {
  it("carries no arbitrary exports", async () => {
    const mod = await import("@/app/api/billing/razorpay/order/route");
    const allowed = new Set(["POST", "GET", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "runtime", "dynamic", "revalidate", "fetchCache", "preferredRegion", "maxDuration", "generateStaticParams"]);
    const unexpected = Object.keys(mod).filter((k) => k !== "default" && !allowed.has(k));
    expect(unexpected, "a route file may only export what Next.js knows; move helpers to a module").toEqual([]);
  });
});
