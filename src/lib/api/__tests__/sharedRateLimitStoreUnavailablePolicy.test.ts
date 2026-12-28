// A store that cannot answer is not a verdict on the caller (28 Dec 2026). `/api/ai` answered 503 to every caller,
// anonymous included, from ~24 Dec: the per-IP limiter ran a `check_rate_limit` RPC that this repo has measured at
// 1440 ms warm against a 250 ms race, and a strict caller had no fall-through, so a slow store was an outage.
//
// The property strict exists for stays: a refusal must not be convertible into an allow by taking the store down. What
// changes is that only a caller that ASKS for it gets the local counter, and the default is byte-for-byte today's
// behaviour - which is what the MFA, billing and onboarding paths keep.
import { beforeEach, describe, expect, it, vi } from "vitest";

const hang = () => new Promise(() => {}) as any;

beforeEach(() => {
  vi.resetModules();
  delete (globalThis as any).__mockRateLimitClient;
});

async function load(client: any) {
  (globalThis as any).__mockRateLimitClient = client;
  return await import("../sharedRateLimit");
}

describe("what a strict caller does when the store cannot answer", () => {
  it("default: still unavailable, still fail-closed - the MFA and billing paths must not change", async () => {
    const { checkSharedRateLimitStrict } = await load({ rpc: hang });
    const r = await checkSharedRateLimitStrict("mfa:user:1", 5, 60, { timeoutMs: 5 });
    expect(r.source, "the default must stay fail-closed").toBe("unavailable");
    expect(r.allowed).toBe(false);
    expect(r.retryAfter).toBe(30);
  });

  it("use_local_counter: the caller's own counter decides, and the source says so", async () => {
    const { checkSharedRateLimitStrict } = await load({ rpc: hang });
    let calls = 0;
    const r = await checkSharedRateLimitStrict("ai:ip:1.2.3.4", 20, 60, {
      timeoutMs: 5,
      onStoreUnavailable: "use_local_counter",
      localCounter: () => { calls += 1; return { allowed: true, retryAfter: 0, currentCount: 1 }; },
    });
    expect(calls, "the local counter is consulted exactly once").toBe(1);
    expect(r.source).toBe("memory");
    expect(r.allowed).toBe(true);
  });

  it("use_local_counter with no counter supplied still fails closed - it can never become an unlimited allow", async () => {
    // The one shape that would be worse than the outage: asking for the fall-through and forgetting the counter. It
    // must be indistinguishable from fail_closed, not an unconditional allow on the path that costs tokens.
    const { checkSharedRateLimitStrict } = await load({ rpc: hang });
    const r = await checkSharedRateLimitStrict("ai:ip:no-counter", 20, 60, {
      timeoutMs: 5,
      onStoreUnavailable: "use_local_counter",
    });
    expect(r.allowed, "no counter means no allow").toBe(false);
    expect(r.source).toBe("unavailable");
    expect(r.retryAfter).toBe(30);
  });

  it("use_local_counter is not an unmetered allow: the local counter's refusal is the answer", async () => {
    const { checkSharedRateLimitStrict } = await load({ rpc: hang });
    const r = await checkSharedRateLimitStrict("ai:ip:9.9.9.9", 20, 60, {
      timeoutMs: 5,
      onStoreUnavailable: "use_local_counter",
      localCounter: () => ({ allowed: false, retryAfter: 42, currentCount: 20 }),
    });
    expect(r.allowed).toBe(false);
    expect(r.retryAfter).toBe(42);
    expect(r.source).toBe("memory");
  });

  it("a store that answers still decides, whatever the policy says", async () => {
    const { checkSharedRateLimitStrict } = await load({
      rpc: async () => ({ data: { allowed: false, retry_after: 7, current_count: 20 }, error: null }),
    });
    const r = await checkSharedRateLimitStrict("ai:ip:5.6.7.8", 20, 60, {
      timeoutMs: 50,
      onStoreUnavailable: "use_local_counter",
      localCounter: () => ({ allowed: true, retryAfter: 0, currentCount: 0 }),
    });
    expect(r.source, "the store's refusal is not replaceable by the local counter").toBe("shared");
    expect(r.allowed).toBe(false);
    expect(r.retryAfter).toBe(7);
  });

  it("the budget is the caller's: a slow store times out at timeoutMs, not at the shared default", async () => {
    const { checkSharedRateLimitStrict } = await load({ rpc: hang });
    const started = Date.now();
    const r = await checkSharedRateLimitStrict("ai:ip:timing", 20, 60, {
      timeoutMs: 20,
      onStoreUnavailable: "use_local_counter",
      localCounter: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
    });
    const elapsed = Date.now() - started;
    expect(r.allowed).toBe(true);
    expect(elapsed, "it must not wait the 250 ms default").toBeLessThan(200);
  });
});
