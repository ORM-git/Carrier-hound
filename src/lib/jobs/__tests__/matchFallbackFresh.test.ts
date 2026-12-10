import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The empty-match fallback used to re-run the match filter against the same mutated builder, so a
// resume whose titles match nothing could only ever get an empty list. It now runs on a builder that
// never took the match clause, returns the newest visible jobs, and marks its total as an unfiltered
// estimate so no surface presents a corpus-wide count as a count of matches.

const executed: Array<{ count: unknown; ors: string[] }> = [];

function fakeClient() {
  return {
    from(_table: string) {
      let countOpt: unknown;
      const ors: string[] = [];
      const b: any = {
        select(_c?: string, o?: { count?: unknown }) { countOpt = o?.count; return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        or(e: string) { ors.push(e); return b; },
        not() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        range() { return b; },
        limit() { return b; },
        then(res: any, rej: any) {
          executed.push({ count: countOpt, ors: [...ors] });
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

describe("the empty-match fallback does not re-run the match filter", () => {
  it("the pool carries the title terms and the fallback does not", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ sortBy: "match", candidate, preferences, pageSize: 25 });

    expect(executed.length).toBeGreaterThanOrEqual(2);
    expect(executed[0].ors.join(",")).toContain("title.ilike.");
    expect(executed[1].ors.join(",")).not.toContain("title.ilike.");
  });

  it("the fallback still asks for the count it reads, and the total is flagged as unfiltered", async () => {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, pageSize: 25 });

    expect(executed[1].count).toBe("exact");
    expect(res.totalCountScope).toBe("unfiltered_estimate");
  });
});
