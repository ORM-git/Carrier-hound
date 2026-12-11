// Cold deploy, 11 Dec: the signed-in Pro feed answered in 21-38s while the guest path answered in 1.4-2.1s. The
// Pro feed reads a 1000-row pool client-side and ranks it in the browser. Every one of those reads was built with
// count: "exact", and the answer was then thrown away: the composed pool reports its own length as the total, and
// the continuation and tail reads never look at the count at all. An exact count on this filter is a full
// aggregate over the filtered view, so it was the most expensive part of a page nobody measured it on.
//
// These pin the shape: the pool reads ask for no count, the reads whose count does reach the client still do, and
// the total a caller sees is unchanged either way.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Read = { count: string | null; range: number[] | null };
const reads: Read[] = [];

function fakeClient(answer: (read: Read) => { data: any[]; count: number | null }) {
  return {
    from() {
      const rec: Read = { count: null, range: null };
      const b: any = {
        select(_cols: string, opts?: any) {
          rec.count = opts?.count ?? null;
          return b;
        },
        or() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        is() { return b; },
        not() { return b; },
        lt() { return b; },
        gt() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        limit() { return b; },
        range(from: number, to: number) {
          rec.range = [from, to];
          return b;
        },
        then(res: any, rej: any) {
          const settled = { ...rec };
          reads.push(settled);
          const r = answer(settled);
          return Promise.resolve({ data: r.data, error: null, count: r.count }).then(res, rej);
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
const preferences = { roles: ["Backend Engineer"], experienceLevel: "mid", categories: [] } as any;

function row(n: number, title: string) {
  const d = new Date(Date.UTC(2026, 11, 1) - n * 3600 * 1000).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    title,
    location: "Remote",
    category: "engineering",
    remote: true,
    country_code: "IN",
    job_type: "full-time",
    verified: true,
    posted_at: d,
    created_at: d,
    first_seen_at: d,
  };
}
/** Thirty matches across thirty companies, so the per-company cap keeps all of them. */
const matched = Array.from({ length: 30 }, (_, i) => row(i, `Backend Engineer ${i}`));

beforeEach(() => {
  reads.length = 0;
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
});

describe("the count the Pro feed pays for", () => {
  it("the pool read asks for no exact count, and the total is still the pool length", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient((read) => {
      if (read.range && read.range[1] >= 999) return { data: matched, count: 999999 };
      return { data: [], count: 0 };
    });
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    // Page 1 of a 30-row pool is served entirely from the pool: one read, and it carries no count.
    expect(reads.length).toBe(1);
    expect(reads[0].count).toBeNull();
    expect(reads[0].range).toEqual([0, 999]);
    // The total is the composed pool length, not the aggregate the query would have paid for.
    expect(res.totalCount).toBe(30);
    expect(res.jobs.length).toBe(25);
  });

  it("the fallback read still asks for its count, and that count is the total", async () => {
    let call = 0;
    (globalThis as any).__mockSupabaseClient = fakeClient(() => {
      call += 1;
      // 1: the pool finds no title match. 2: the fallback page read.
      if (call === 1) return { data: [], count: 0 };
      return { data: matched.slice(0, 25), count: 42 };
    });
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    expect(reads.length).toBe(2);
    expect(reads[0].count).toBeNull();
    expect(reads[1].count).toBe("exact");
    expect(res.totalCount).toBe(42);
  });
});
