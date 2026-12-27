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
  RATE_LIMIT_RPC_TIMEOUT_MS,
  SHARED_DECISION_REUSE_MS,
  _peekSharedDecision,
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
    // The reuse carries the path that granted it: this one came from the store's own answer.
    expect(second.reusedDecisionFrom).toBe("store");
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
    recordSharedDecision("demo-ip:7.7.7.7", "store");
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
    recordSharedDecision("demo-ip:8.8.8.8", "store");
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
    recordSharedDecision("", "store");
    await checkSharedRateLimit("demo-corpus:ip:6.6.6.6", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:6.6.6.6",
    });
    expect(calls).toHaveLength(1);
  });
});

/**
 * Which path granted the allow (24 Dec).
 *
 * `#3454` gave the store a 250ms budget and production is slower than that every time, so the mint's allow is now the
 * local counter's, not the store's. These cells pin that the recorded decision says so, because a read served off a
 * local allow and a read the shared limiter allowed are not the same evidence and must stay tellable apart.
 */
describe("a reused decision names the path that granted it", () => {
  it("records the local fallback's allow as local when the store does not answer", async () => {
    const calls: string[] = [];
    // A store that never answers: what production does now, per the mint's 250ms mark.
    const client = {
      rpc: () => {
        calls.push("rpc");
        return new Promise(() => {});
      },
    };
    const pending = checkSharedRateLimit("demo-session:ip:1.2.3.4", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:1.2.3.4",
    });
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_RPC_TIMEOUT_MS + 1);
    const minted = await pending;
    expect(minted.allowed).toBe(true);
    expect(calls).toHaveLength(1);
    expect(_peekSharedDecision("demo-ip:1.2.3.4")?.grantedBy).toBe("local");

    // The read that follows reuses it without waiting on the store again, and says whose allow it was.
    const read = await checkSharedRateLimit("demo-corpus:ip:1.2.3.4", 120, 60, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:1.2.3.4",
    });
    expect(read.allowed).toBe(true);
    expect(read.reusedDecisionFrom).toBe("local");
    expect(calls).toHaveLength(1);
  });

  it("records the store's own allow as store", async () => {
    const { client } = fakeStore(true);
    await checkSharedRateLimit("demo-session:ip:9.8.7.6", 60, 3600, localBudget(), {
      client,
      shareDecisionAs: "demo-ip:9.8.7.6",
    });
    expect(_peekSharedDecision("demo-ip:9.8.7.6")?.grantedBy).toBe("store");
  });

  it("records nothing when the local counter refuses", async () => {
    const calls: string[] = [];
    const client = {
      rpc: () => {
        calls.push("rpc");
        return new Promise(() => {});
      },
    };
    const pending = checkSharedRateLimit("demo-session:ip:5.5.5.5", 60, 3600, localBudget(false), {
      client,
      shareDecisionAs: "demo-ip:5.5.5.5",
    });
    await vi.advanceTimersByTimeAsync(RATE_LIMIT_RPC_TIMEOUT_MS + 1);
    const refused = await pending;
    expect(refused.allowed).toBe(false);
    // A refusal is never remembered, whichever path made it.
    expect(_peekSharedDecision("demo-ip:5.5.5.5")).toBeUndefined();
  });

  it("carries no path on a caller that did not reuse anything", async () => {
    const { client } = fakeStore(true);
    const answer = await checkSharedRateLimit("demo-corpus:ip:3.4.5.6", 120, 60, localBudget(), { client });
    expect(answer.allowed).toBe(true);
    expect(answer.reusedDecisionFrom).toBeUndefined();
  });
});
