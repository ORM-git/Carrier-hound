/**
 * One Supabase round trip per demo funnel, not two.
 *
 * Measured on 21 Dec 2026: a guest's demo page calls the cost guard twice within a second - the mint, then the read -
 * and every Supabase call costs about a second (`docs/perf/supabase-call-latency.md`: 746-1,014ms for this RPC,
 * 1.27-1.33s for a read that touches no table, mean statement execution 3.45ms over 196,586 calls). The reuse below is
 * what turns those two calls into one; these cells pin the four properties that make it safe:
 *
 *  - the second call inside the window does not reach the store,
 *  - a refusal is never reused,
 *  - the reuse expires,
 *  - and the caller's own budget still applies inside the window, so a route's ceiling does not move.
 *
 * The last cell pins the default: a caller that does not ask for reuse is untouched.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SHARED_DECISION_REUSE_MS,
  _resetSharedDecisionReuse,
  checkSharedRateLimit,
  recordSharedDecision,
} from "@/lib/api/sharedRateLimit";

/** A client whose `check_rate_limit` RPC answers as told and records every call. */
function fakeStore(allowed = true) {
  const calls: Array<{ name: string; args: any }> = [];
  const client = {
    rpc: (name: string, args: any) => {
      calls.push({ name, args });
      return Promise.resolve({
        data: [{ allowed, retry_after: allowed ? 0 : 42, current_count: calls.length }],
        error: null,
      });
    },
  };
  return { calls, client };
}

const localBudget = (allowed = true) => () => ({ allowed, retryAfter: allowed ? 0 : 7, currentCount: 1 });

beforeEach(() => {
  vi.useFakeTimers();
  _resetSharedDecisionReuse();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("one identity, one rate-limit decision", () => {
  it("answers the funnel's second call without a second round trip", async () => {
    const { calls, client } = fakeStore(true);
    const first = await checkSharedRateLimit("demo-session:ip:1.2.3.4", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:1.2.3.4",
    });
    const second = await checkSharedRateLimit("demo-corpus:ip:1.2.3.4", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:1.2.3.4",
    });
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);
    // One store call for the pair: that is the second the fix removes.
    expect(calls).toHaveLength(1);
    expect(second.source).toBe("memory");
  });

  it("never reuses a refusal", async () => {
    const { calls, client } = fakeStore(false);
    const first = await checkSharedRateLimit("demo-session:ip:5.6.7.8", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:5.6.7.8",
    });
    const second = await checkSharedRateLimit("demo-corpus:ip:5.6.7.8", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:5.6.7.8",
    });
    expect(first.allowed).toBe(false);
    expect(second.allowed).toBe(false);
    // A refusal is the answer that has to stay authoritative: it is asked again.
    expect(calls).toHaveLength(2);
  });

  it("stops reusing once the window has passed", async () => {
    const { calls, client } = fakeStore(true);
    await checkSharedRateLimit("demo-session:ip:9.9.9.9", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:9.9.9.9",
    });
    await vi.advanceTimersByTimeAsync(SHARED_DECISION_REUSE_MS + 1);
    await checkSharedRateLimit("demo-corpus:ip:9.9.9.9", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:9.9.9.9",
    });
    expect(calls).toHaveLength(2);
  });

  it("does not let one identity's allow answer for another", async () => {
    const { calls, client } = fakeStore(true);
    await checkSharedRateLimit("demo-session:ip:1.1.1.1", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:1.1.1.1",
    });
    await checkSharedRateLimit("demo-session:ip:2.2.2.2", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:2.2.2.2",
    });
    expect(calls).toHaveLength(2);
  });

  it("still applies the caller's own budget inside the window", async () => {
    const { calls, client } = fakeStore(true);
    await checkSharedRateLimit("demo-session:ip:3.3.3.3", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:3.3.3.3",
    });
    // The store allowed this identity a moment ago, but this route's own budget is spent: the local limiter decides.
    const second = await checkSharedRateLimit("demo-corpus:ip:3.3.3.3", 120, 60, localBudget(false), {
      client,
      shareDecisionAs: "demo-ip:3.3.3.3",
    });
    expect(second.allowed).toBe(false);
    expect(second.retryAfter).toBe(7);
    expect(calls).toHaveLength(1);
  });

  it("leaves a caller that did not ask for reuse exactly as it was", async () => {
    const { calls, client } = fakeStore(true);
    await checkSharedRateLimit("demo-session:ip:4.4.4.4", 60, 3600, localBudget(), { client });
    await checkSharedRateLimit("demo-session:ip:4.4.4.4", 60, 3600, localBudget(), { client });
    expect(calls).toHaveLength(2);
  });
});

/**
 * The mint's answer does not always come from Supabase any more.
 *
 * Since #3051 the mint asks Redis first (`src/lib/api/redisRateLimit.ts`, one atomic EVAL), and when Redis decides, the
 * Supabase branch never runs - so there is no Supabase allow to inherit and the read would pay its own round trip. The
 * route records the Redis allow through `recordSharedDecision` instead. These cells pin that seam: a recorded allow is
 * honoured, it expires on the same window, and nothing is recorded for an identity that was not allowed.
 */
describe("a decision recorded by another store feeds the same reuse", () => {
  it("answers the read from a Redis allow without a Supabase call", async () => {
    const { calls, client } = fakeStore(true);
    // The mint: Redis allowed, so the route records it and Supabase is never consulted.
    recordSharedDecision("demo-ip:7.7.7.7");
    const read = await checkSharedRateLimit("demo-corpus:ip:7.7.7.7", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:7.7.7.7",
    });
    expect(read.allowed).toBe(true);
    expect(read.source).toBe("memory");
    expect(calls).toHaveLength(0);
  });

  it("uses the same window the Supabase path uses", async () => {
    const { calls, client } = fakeStore(true);
    recordSharedDecision("demo-ip:8.8.8.8");
    vi.advanceTimersByTime(SHARED_DECISION_REUSE_MS - 1_000);
    await checkSharedRateLimit("demo-corpus:ip:8.8.8.8", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:8.8.8.8",
    });
    expect(calls).toHaveLength(0);
    vi.advanceTimersByTime(2_000);
    await checkSharedRateLimit("demo-corpus:ip:8.8.8.8", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:8.8.8.8",
    });
    expect(calls).toHaveLength(1);
  });

  it("records nothing for an empty identity", async () => {
    const { calls, client } = fakeStore(true);
    recordSharedDecision("");
    await checkSharedRateLimit("demo-corpus:ip:6.6.6.6", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:6.6.6.6",
    });
    expect(calls).toHaveLength(1);
  });
});
