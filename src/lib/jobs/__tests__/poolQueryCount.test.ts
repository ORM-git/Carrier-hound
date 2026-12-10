import { afterEach, beforeEach, describe, expect, it } from "vitest";

// Shape B of the /jobs first-load fix: the pool read must not ask Postgres for an exact count.
// The pool's total is the ranked pool's own length (count = cappedPool.length), so an exact count
// over the whole matching corpus was evaluated on every load and then discarded. The plain newest
// listing and the fallback still read res.count, so they keep asking for it.

const executed: Array<{ count: unknown }> = [];

function fakeClient() {
  return {
    from(_table: string) {
      let countOpt: unknown;
      const b: any = {
        select(_c?: string, o?: { count?: unknown }) { countOpt = o?.count; return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        or() { return b; },
        not() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        range() { return b; },
        limit() { return b; },
        then(res: any, rej: any) {
          executed.push({ count: countOpt });
          return Promise.resolve({ data: [], error: null, count: 0 }).then(res, rej);
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "no session" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
}

const candidate = { headline: "Backend Engineer", skills: ["Node.js"], experience: [] } as any;
const preferences = { roles: ["Backend Engineer"], experienceLevel: "mid" } as any;

beforeEach(() => {
  (globalThis as any).__mockSupabaseClient = fakeClient();
  executed.length = 0;
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
});

describe("the /jobs pool query does not ask for an exact count", () => {
  it("match sort with a resume: the first query carries no count", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ sortBy: "match", candidate, preferences, pageSize: 25 });
    expect(executed.length).toBeGreaterThan(0);
    expect(executed[0].count).toBeUndefined();
  });

  it("newest sort still asks for the count it reads", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ sortBy: "newest", pageSize: 25 });
    expect(executed.length).toBeGreaterThan(0);
    expect(executed[0].count).toBe("exact");
  });
});
