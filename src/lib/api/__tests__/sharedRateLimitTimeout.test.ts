import { describe, it, expect, vi, afterEach } from "vitest";
import { checkSharedRateLimit, RATE_LIMIT_RPC_TIMEOUT_MS } from "../sharedRateLimit";

/**
 * A slow shared store must not hold a request (24 Dec).
 *
 * Measured on the owner's signed-in page: `check_rate_limit` took 5545ms on a cold read, 1581ms of it on the critical
 * path after the pool had already returned, and that was the difference between the page ranking and the page falling
 * back to floor-scored rows. The function itself is a single-row primary-key upsert, so the cost was the second
 * connection the RPC needs while the feed query holds one - not its own work.
 *
 * The module already falls through to the caller's in-memory limiter when the store errors. These two cells pin the
 * other half of that rule: a store too slow to answer is the same failure as one that answers with an error, and a
 * store that answers quickly still enforces exactly as it did before.
 */

function slowClient(delayMs: number) {
  return {
    rpc: () =>
      new Promise((resolve) =>
        setTimeout(() => resolve({ data: [{ allowed: true, retry_after: 0, current_count: 1 }], error: null }), delayMs),
      ),
  };
}

function fastClient(row: { allowed: boolean; retry_after: number; current_count: number }) {
  return { rpc: async () => ({ data: [row], error: null }) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a shared store that is too slow to answer", () => {
  it("stops being waited for at the budget, and the request is answered from the local counter", async () => {
    const started = Date.now();
    const result = await checkSharedRateLimit(
      "recommended:ip:203.0.113.7",
      60,
      60,
      () => ({ allowed: true, retryAfter: 0, currentCount: 4 }),
      { client: slowClient(5000) },
    );
    const elapsed = Date.now() - started;

    // It gave up at its own budget rather than waiting out the store.
    expect(elapsed, "the wait is bounded by the budget, not by the store").toBeLessThan(
      RATE_LIMIT_RPC_TIMEOUT_MS + 500,
    );
    // And the answer is the fallback's, unchanged in shape from any other answer.
    expect(result.source, "a slow store answers from the local counter").toBe("memory");
    expect(result.allowed, "and an allowed caller is still allowed").toBe(true);
    expect(result.currentCount, "the local count is carried through, not zeroed").toBe(4);
  }, 20000);

  it("still denies, and still carries its retry, when the local counter is over the limit", async () => {
    const result = await checkSharedRateLimit(
      "recommended:ip:203.0.113.8",
      60,
      60,
      () => ({ allowed: false, retryAfter: 12, currentCount: 61 }),
      { client: slowClient(5000) },
    );
    expect(result.source).toBe("memory");
    expect(result.allowed, "a slow store must not turn a denial into an allow").toBe(false);
    expect(result.retryAfter, "the retry the local counter asked for is what the caller gets").toBe(12);
  }, 20000);
});

describe("a shared store that answers in time", () => {
  it("enforces its own verdict, so the timeout cannot be passing by deleting the check", async () => {
    const result = await checkSharedRateLimit(
      "recommended:ip:203.0.113.9",
      60,
      60,
      () => ({ allowed: true, retryAfter: 0, currentCount: 0 }),
      { client: fastClient({ allowed: false, retry_after: 9, current_count: 99 }) },
    );
    expect(result.source, "a healthy store is the source of truth").toBe("shared");
    expect(result.allowed, "a fast store's denial is enforced, not overridden by the fallback").toBe(false);
    expect(result.retryAfter).toBe(9);
    expect(result.currentCount).toBe(99);
  }, 20000);

  it("allows when the store allows, and the fallback is never consulted", async () => {
    const fallback = vi.fn(() => ({ allowed: false, retryAfter: 30, currentCount: 999 }));
    const result = await checkSharedRateLimit("recommended:ip:203.0.113.10", 60, 60, fallback, {
      client: fastClient({ allowed: true, retry_after: 0, current_count: 7 }),
    });
    expect(result.source).toBe("shared");
    expect(result.allowed).toBe(true);
    expect(result.currentCount).toBe(7);
    expect(fallback, "the local counter is not read when the store answered").not.toHaveBeenCalled();
  }, 20000);
});
