/**
 * A slow rate-limit store must not refuse a reader on the pricing page (main, 28 Dec 2026).
 *
 * `check_rate_limit` misses its 250 ms budget on every sample we have (`server-timing: ratelimit;dur=250`, 3 of 3 feed
 * requests at 17:03). This route called the strict limiter with no budget and no fallback, so a store that could not
 * answer refused the reader with 503 RATE_LIMIT_UNAVAILABLE - on the page that decides what they may buy, and before
 * their plan was read. Same fix as the order route: the isolate's own counter decides while the store cannot answer.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    rpc: async () => { throw new Error("store is down"); },
  }),
}));

import {
  PLAN_ELIGIBILITY_LIMIT,
  planEligibilityRateLimitOptions,
  planEligibilityLimitRpcTimeoutMs,
  _resetPlanEligibilityRateLimitStore,
} from "@/lib/billing/planEligibilityRateLimit";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT } from "@/lib/ai/serviceHandler";

const KEY = "billing_plan_eligibility:user:u-reader";
const opts = (env: Record<string, any> = {}) => planEligibilityRateLimitOptions(env, KEY);

beforeAll(() => {
  // A configured store whose calls fail: the live shape (slow or erroring, not absent). With no client at all the
  // helper reports unavailable before consulting any fallback, which is a different path.
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
});

beforeEach(() => { _resetPlanEligibilityRateLimitStore(); });

describe("the pricing page's limiter survives a store that cannot answer", () => {
  it("opts in to the local counter, at the same window and ceiling as the shared call, with a budget", () => {
    const o = opts();
    expect(o.onStoreUnavailable, "without this the strict default refuses the reader").toBe("use_local_counter");
    expect(o.localCounter!()).toMatchObject({ allowed: true });
    expect(PLAN_ELIGIBILITY_LIMIT).toEqual({ maxRequests: 30, windowSeconds: 60 });
    expect(o.timeoutMs, "the 250 ms shared default is smaller than the RPC it times").toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
  });

  it("proceeds on the local counter instead of the 503", async () => {
    const r = await checkSharedRateLimitStrict(KEY, PLAN_ELIGIBILITY_LIMIT.maxRequests, PLAN_ELIGIBILITY_LIMIT.windowSeconds, opts());
    expect(r.allowed, JSON.stringify(r)).toBe(true);
    expect(r.source).not.toBe("unavailable");
  });

  it("still refuses at the counter's ceiling - a fallback is not an unmetered allow", async () => {
    for (let i = 0; i < PLAN_ELIGIBILITY_LIMIT.maxRequests; i += 1) {
      const r = await checkSharedRateLimitStrict(KEY, PLAN_ELIGIBILITY_LIMIT.maxRequests, PLAN_ELIGIBILITY_LIMIT.windowSeconds, opts());
      expect(r.allowed, `call ${i + 1} of ${PLAN_ELIGIBILITY_LIMIT.maxRequests}`).toBe(true);
    }
    const refused = await checkSharedRateLimitStrict(KEY, PLAN_ELIGIBILITY_LIMIT.maxRequests, PLAN_ELIGIBILITY_LIMIT.windowSeconds, opts());
    expect(refused.allowed).toBe(false);
    expect(refused.source).not.toBe("unavailable");
  });

  it("and the strict default is still fail-closed for a caller that does not opt in", async () => {
    const strict = await checkSharedRateLimitStrict("guard:plan-eligibility", 30, 60, { timeoutMs: 50 });
    expect(strict.allowed).toBe(false);
    expect(strict.source).toBe("unavailable");
  });

  it("waits the AI path's budget by default, overridable per deployment", () => {
    expect(planEligibilityLimitRpcTimeoutMs(undefined)).toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
    expect(planEligibilityLimitRpcTimeoutMs({ PLAN_ELIGIBILITY_LIMIT_RPC_TIMEOUT_MS: "3000" })).toBe(3000);
    expect(planEligibilityLimitRpcTimeoutMs({ AI_LIMIT_RPC_TIMEOUT_MS: "2500" })).toBe(2500);
  });

  it("and the route file exports only what the framework knows", async () => {
    const mod = await import("@/app/api/billing/plan-eligibility/route");
    const allowed = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "runtime", "dynamic", "revalidate", "fetchCache", "preferredRegion", "maxDuration"]);
    expect(Object.keys(mod).filter((k) => k !== "default" && !allowed.has(k))).toEqual([]);
  });
});
