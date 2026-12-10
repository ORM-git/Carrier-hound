import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The feed used to end at the last match: the continuation that was supposed to keep it going could fail
// silently, its rows were filtered to score > 0, and it re-read the newest 1000 rows on every page. These
// tests pin the three parts of the fix: a failed tail degrades instead of ending, tail rows are ordered but
// never dropped, and the tail is keyset-paged under a fixed card budget.

const calls: Array<{ ors: string[]; is: Array<[string, unknown]>; lts: Array<[string, unknown]>; range: number[] | null }> = [];

type Rows = any[];

function fakeClient(poolRows: Rows, tailRows: Rows | (() => Rows), tailError: any = null) {
  let call = 0;
  return {
    from(_table: string) {
      const ors: string[] = [];
      const is: Array<[string, unknown]> = [];
      const lts: Array<[string, unknown]> = [];
      let range: number[] | null = null;
      const b: any = {
        select() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        or(e: string) { ors.push(e); return b; },
        is(col: string, v: unknown) { is.push([col, v]); return b; },
        lt(col: string, v: unknown) { lts.push([col, v]); return b; },
        gt() { return b; },
        not() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        range(from: number, to: number) { range = [from, to]; return b; },
        limit() { return b; },
        then(res: any, rej: any) {
          call++;
          calls.push({ ors: [...ors], is: [...is], lts: [...lts], range });
          const payload = call === 1
            ? { data: poolRows, error: null, count: poolRows.length }
            : { data: tailError ? null : (typeof tailRows === "function" ? tailRows() : tailRows), error: tailError, count: 0 };
          return Promise.resolve(payload).then(res, rej);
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

function uuid(n: number) {
  const tail = String(n).padStart(12, "0");
  return `00000000-0000-4000-8000-${tail}`;
}

function job(n: number, title = "Backend Engineer", day = 10) {
  return {
    id: uuid(n),
    title,
    company: "Acme",
    location: "Remote",
    category: "engineering",
    posted_at: `2026-12-${String(day).padStart(2, "0")}T00:00:00+00:00`,
    created_at: `2026-12-${String(day).padStart(2, "0")}T00:00:00+00:00`,
    is_active: true,
    status: "active",
    remote: true,
    verified: true,
  };
}

const matchedPool = [job(1), job(2), job(3)];
const tail = Array.from({ length: 60 }, (_, i) => job(100 + i, "Warehouse Associate", 9));

beforeEach(() => {
  calls.length = 0;
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
});

describe("the feed continues past the matched pool", () => {
  it("fills the rest of the page from the tail and returns a cursor for the next one", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, tail.slice(0, 22));
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    expect(res.jobs.length).toBe(25);
    expect(res.hasNextPage).toBe(true);
    expect(res.totalCount).toBe(3); // the total stays the matched total
    expect(res.tailCursor).toBeTruthy();
    expect(res.tailCursor!.startsWith("t1|")).toBe(true);
  });

  it("the next page continues from the keyset anchor instead of re-reading the newest rows", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, tail.slice(22, 44));
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const cursor = `t1|2026-12-09T00:00:00+00:00|${uuid(121)}`;

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 2, pageSize: 25, tailCursor: cursor });

    const tailCall = calls[calls.length - 1];
    const keyset = tailCall.ors.find((o) => o.includes("posted_at.lt.")) ?? "";
    expect(keyset).toContain("2026-12-09T00:00:00+00:00");
    expect(keyset).toContain(uuid(121));
    expect(res.jobs.length).toBe(22);
    expect(res.tailCursor!.startsWith("t1|2026-12-")).toBe(true);
  });

  it("a tail that cannot run degrades the feed instead of rendering an end of list", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, [], { message: "canceling statement due to statement timeout" });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    expect(res.isDegraded).toBe(true);
  });

  it("the tail stops at the card budget", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, tail);
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const spent = `t1|2026-12-01T00:00:00+00:00|${uuid(999)}`;

    // page 10 starts at row 225: 222 cards past the 3 scored matches, so the 200-card budget is spent.
    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 10, pageSize: 25, tailCursor: spent });

    expect(res.jobs.length).toBe(0);
    expect(res.hasNextPage).toBe(false);
    expect(res.tailCursor).toBeUndefined();
  });
});

describe("rows the scorer declined still reach the feed", () => {
  it("keeps them after the scored rows instead of collapsing a pool of 8 to its 3 matches", async () => {
    // Five of the eight rows score zero on the reader's profile, the way seniority, country or salary zero
    // most of a broad pool: they are declined by the scorer, not by the title match that put them in the pool.
    const pool = [
      job(1), job(2), job(3),
      job(11, "Warehouse Associate", 9),
      job(12, "Night Auditor", 8),
      job(13, "Line Cook", 7),
      job(14, "Security Guard", 6),
      job(15, "Store Assistant", 5),
    ];
    (globalThis as any).__mockSupabaseClient = fakeClient(pool, []);
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    const ids = res.jobs.map((j: any) => j.id);
    for (const row of pool) expect(ids).toContain(row.id);
    expect(res.totalCount).toBeLessThan(pool.length);
  });
});

describe("rankContinuation orders the tail and never drops from it", () => {
  it("keeps every row even when the relaxed scorer scores them all zero", async () => {
    const { rankContinuation } = await import("@/lib/jobs/recommendations");
    const rows = [
      { id: "a", title: "Warehouse Associate", posted_at: "2026-12-09T00:00:00+00:00" },
      { id: "b", title: "Night Auditor", posted_at: "2026-12-08T00:00:00+00:00" },
      { id: "c", title: "Line Cook", posted_at: "2026-12-07T00:00:00+00:00" },
    ] as any[];

    const out = rankContinuation(rows, { roles: ["Backend Engineer"], experienceLevel: "mid" } as any);

    expect(out.map((r: any) => r.id).sort()).toEqual(["a", "b", "c"]);
  });
});
