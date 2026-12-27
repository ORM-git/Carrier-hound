import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceExpiryCursor, FIRST_EXPIRY_CURSOR, runJobCleanup } from "../../../scripts/cleanup";

/**
 * The expiry read pages over 1,000-row responses instead of raising p_limit (27 Dec 2026).
 *
 * Two phases, because the read is ordered `last_seen_at asc nulls first, id asc`: the null block by id, then the dated
 * rows on (last_seen_at, id). These cells pin the walk itself and the two things that can go wrong in it: a page that
 * does not advance (a loop that would never end) and a database that still has the six-argument function (the code
 * ships before the migration).
 */

const row = (id: string, last_seen_at: string | null = "2026-12-01T00:00:00Z") => ({ id, last_seen_at });

describe("advanceExpiryCursor", () => {
  it("starts in the null block and walks it by id", () => {
    const step = advanceExpiryCursor(FIRST_EXPIRY_CURSOR, [row("a", null), row("b", null)], 2);
    expect(step.cursor).toEqual({ nullsDone: false, afterLastSeenAt: null, afterId: "b" });
    expect(step.done).toBe(false);
    expect(step.switchedToPhase2).toBe(false);
  });

  it("hands over to the dated rows when the null block comes back short", () => {
    const step = advanceExpiryCursor(FIRST_EXPIRY_CURSOR, [row("a", null)], 2);
    expect(step.cursor).toEqual({ nullsDone: true, afterLastSeenAt: null, afterId: null });
    expect(step.switchedToPhase2).toBe(true);
    expect(step.done).toBe(false);
  });

  it("hands over when the null block is empty", () => {
    const step = advanceExpiryCursor(FIRST_EXPIRY_CURSOR, [], 2);
    expect(step.switchedToPhase2).toBe(true);
    expect(step.done).toBe(false);
  });

  it("walks the dated rows on the pair", () => {
    const step = advanceExpiryCursor({ nullsDone: true, afterLastSeenAt: null, afterId: null }, [row("c"), row("d")], 2);
    expect(step.cursor).toEqual({ nullsDone: true, afterLastSeenAt: "2026-12-01T00:00:00Z", afterId: "d" });
    expect(step.done).toBe(false);
  });

  it("ends the read on a short dated page or an empty one", () => {
    expect(advanceExpiryCursor({ nullsDone: true, afterLastSeenAt: null, afterId: null }, [row("c")], 2).done).toBe(true);
    expect(advanceExpiryCursor({ nullsDone: true, afterLastSeenAt: null, afterId: null }, [], 2).done).toBe(true);
  });

  it("flags a page that did not advance, in either phase", () => {
    const nulls = advanceExpiryCursor({ nullsDone: false, afterLastSeenAt: null, afterId: "b" }, [row("a", null), row("b", null)], 2);
    expect(nulls.stalled).toBe(true);
    const dated = advanceExpiryCursor(
      { nullsDone: true, afterLastSeenAt: "2026-12-01T00:00:00Z", afterId: "d" },
      [row("c"), row("d")],
      2
    );
    expect(dated.stalled).toBe(true);
  });
});

/** A client that answers the expiry rpc from a script, and everything else with empty data. */
function fakeClient(script: Array<{ data?: any[]; error?: any }>) {
  const calls: Array<Record<string, any>> = [];
  const supabase: any = {
    rpc: async (name: string, args: Record<string, any>) => {
      if (name === "job_expiry_candidate_count") return { data: 0, error: null };
      calls.push(args);
      const next = script.shift();
      return next ?? { data: [], error: null };
    },
    from: () => {
      const chain: any = {
        select: () => chain,
        update: () => chain,
        delete: () => chain,
        eq: () => chain,
        or: () => chain,
        is: () => chain,
        in: () => chain,
        gt: () => chain,
        lt: () => chain,
        order: () => chain,
        limit: async () => ({ data: [], error: null }),
        range: async () => ({ data: [], error: null }),
        then: (resolve: any) => resolve({ data: [], error: null, count: 0 }),
      };
      return chain;
    },
  };
  return { supabase, calls };
}

const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
};

describe("the expiry read pages instead of raising p_limit", () => {
  afterEach(() => vi.restoreAllMocks());

  it("walks the null block, then the dated rows, and reports calls and rows", async () => {
    quiet();
    const { supabase, calls } = fakeClient([
      { data: [row("n1", null)] }, // short: the null block ends
      { data: [row("d1"), row("d2")] }, // short: the dated rows end
    ]);
    const result = await runJobCleanup(supabase, { skipUnseenCheck: true });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ p_nulls_done: false, p_after_last_seen_at: null, p_after_id: null, p_limit: 1000 });
    expect(calls[1]).toMatchObject({ p_nulls_done: true, p_after_last_seen_at: null, p_after_id: null });
    expect(result.expiryReadSource).toBe("function");
  });

  it("falls back to the single call when the database has no cursor yet, and counts one call", async () => {
    quiet();
    const missing = { code: "PGRST202", message: "Could not find the function public.job_expiry_candidates(...)" };
    const { supabase, calls } = fakeClient([{ error: missing }, { data: [row("d1")] }]);
    const result = await runJobCleanup(supabase, { skipUnseenCheck: true });
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toHaveProperty("p_nulls_done"); // the six-argument call
    expect(result.expiryReadSource).toBe("function");
  });

  it("treats a page that does not advance as a failed stage rather than reading it forever", async () => {
    quiet();
    // A full page whose last id is the cursor's own id: the walk would ask for the same rows again forever.
    const supabase: any = {
      rpc: async (name: string, args: Record<string, any>) => {
        if (name === "job_expiry_candidate_count") return { data: 0, error: null };
        return { data: Array.from({ length: args.p_limit }, () => row("same-id", null)), error: null };
      },
      from: () => {
        const chain: any = {
          select: () => chain, update: () => chain, delete: () => chain, eq: () => chain, or: () => chain,
          is: () => chain, in: () => chain, gt: () => chain, lt: () => chain, order: () => chain,
          limit: async () => ({ data: [], error: null }), range: async () => ({ data: [], error: null }),
          then: (resolve: any) => resolve({ data: [], error: null, count: 0 }),
        };
        return chain;
      },
    };
    const result = await runJobCleanup(supabase, { skipUnseenCheck: true });
    expect(result.failures.some((f) => f.message.includes("did not advance"))).toBe(true);
  });
});
