import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The feed used to end at the last match. Three separate reasons, pinned here:
//  1. the continuation re-read the same newest window every page, so dedupe appended nothing;
//  2. rows the scorer declined were dropped, so a pool of 1000 could render as 4 cards;
//  3. a failed continuation was swallowed and rendered as "end of list".

const calls: Array<{ ors: string[]; range: number[] | null }> = [];

function fakeClient(poolRows: any[], corpusRows: any[], tailError: any = null) {
  let call = 0;
  return {
    from(_table: string) {
      const ors: string[] = [];
      let range: number[] | null = null;
      const b: any = {
        select() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        or(e: string) { ors.push(e); return b; },
        is() { return b; },
        lt() { return b; },
        gt() { return b; },
        not() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        range(from: number, to: number) { range = [from, to]; return b; },
        limit() { return b; },
        then(res: any, rej: any) {
          call++;
          calls.push({ ors: [...ors], range });
          if (call === 1) {
            return Promise.resolve({ data: poolRows, error: null, count: poolRows.length }).then(res, rej);
          }
          if (tailError) return Promise.resolve({ data: null, error: tailError, count: 0 }).then(res, rej);
          // Apply the keyset the way PostgREST would: rows strictly older than the anchor, in corpus order.
          const or = ors.find((o) => o.includes("posted_at.lt.")) ?? "";
          const m = or.match(/id\.lt\.([0-9a-f-]{36})/);
          const start = m ? corpusRows.findIndex((r) => r.id === m[1]) + 1 : 0;
          const asked = range ? range[1] - range[0] + 1 : 25;
          return Promise.resolve({ data: corpusRows.slice(start, start + asked), error: null, count: 0 }).then(res, rej);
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
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** A corpus in the tail's own order: newest first, ids descending with the posting time. */
function corpus(size: number, from = 0, title = "Warehouse Associate") {
  return Array.from({ length: size }, (_, i) => {
    const n = from + i;
    const d = new Date(Date.UTC(2026, 10, 1) - n * 3600 * 1000).toISOString();
    return {
      id: uuid(n), title, company: `Company ${n}`, location: "Remote", category: "engineering",
      posted_at: d, created_at: d, is_active: true, status: "active", remote: true, verified: true,
    };
  });
}

const matchedPool = corpus(3, 0, "Backend Engineer");

beforeEach(() => { calls.length = 0; });
afterEach(() => { delete (globalThis as any).__mockSupabaseClient; });

describe("the feed continues past the matched pool", () => {
  it("fills the rest of the page from the tail and returns a cursor for the next one", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, corpus(200));
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    expect(res.jobs.length).toBe(25);
    expect(res.hasNextPage).toBe(true);
    expect(res.totalCount).toBe(3);
    expect(res.tailCursor!.startsWith("t1|")).toBe(true);
  });

  it("walks past a composed pool that fills the tail's first windows", async () => {
    // QA's reproduction: 100 matched rows over a 400-row corpus. The composed block is the newest 100, so
    // the tail's first windows are entirely duplicates. Exhaustion must not be inferred from that.
    const pool = corpus(100, 0, "Backend Engineer");
    (globalThis as any).__mockSupabaseClient = fakeClient(pool, corpus(400));
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const fifth = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 5, pageSize: 25 });
    expect(fifth.jobs.length).toBe(25);
    expect(fifth.hasNextPage).toBe(true);
    expect(fifth.jobs.map((j: any) => j.id)).toEqual(corpus(400).slice(100, 125).map((r) => r.id));
  });

  it("serves consecutive tail pages with no gap and no repeat", async () => {
    const pool = corpus(100, 0, "Backend Engineer");
    (globalThis as any).__mockSupabaseClient = fakeClient(pool, corpus(400));
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 5; page <= 8; page++) {
      const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page, pageSize: 25, tailCursor: cursor });
      seen.push(...res.jobs.map((j: any) => j.id));
      cursor = res.tailCursor ?? undefined;
    }

    expect(seen).toEqual(corpus(400).slice(100, 200).map((r) => r.id));
  });

  it("serves a contiguous run when half the pool is declined by the saved location", async () => {
    // QA's shape: 400-row corpus, a 100-row pool of which half score and half are declined on location. The
    // window and the page are the same size, so nothing between the served rows can be skipped.
    const c = corpus(400);
    const pool = c.slice(0, 100).map((r, i) =>
      i % 2 === 0
        ? { ...r, title: "Backend Engineer", location: "Remote" }
        : { ...r, title: "Warehouse Associate", location: "Pune, India" }
    );
    (globalThis as any).__mockSupabaseClient = fakeClient(pool, c);
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 5; page <= 8; page++) {
      const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page, pageSize: 25, tailCursor: cursor });
      seen.push(...res.jobs.map((j: any) => j.id));
      cursor = res.tailCursor ?? undefined;
    }

    expect(seen).toEqual(c.slice(100, 200).map((r) => r.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  /**
   * Pages 5 onward until the feed ends. Each page gets its own client, the way each page is its own server call.
   * Returns the ids served, in order, and how the walk ended.
   */
  async function drainTail(pool: any[], c: any[]) {
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const served: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (let page = 5; page <= 40; page++) {
      (globalThis as any).__mockSupabaseClient = fakeClient(pool, c);
      const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page, pageSize: 25, tailCursor: cursor });
      served.push(...res.jobs.map((j: any) => j.id));
      cursor = res.tailCursor ?? undefined;
      pages++;
      if (!res.hasNextPage) break;
    }
    return { served, pages };
  }

  /** The corpus rows the tail should serve, in corpus order: everything the composed pool does not hold. */
  function expectedTail(pool: any[], c: any[]) {
    const poolIds = new Set(pool.map((r) => r.id));
    return c.filter((r) => !poolIds.has(r.id)).map((r) => r.id);
  }


  it("starts at the newest corpus row with ten matches scattered through the first twenty", async () => {
    // The reverted shortcut anchored the tail below the composed pool, so every base row newer than the pool's
    // oldest row that was not itself a match was skipped and never shown on any page. Ten matches in the first
    // twenty rows means the tail must still open on row 1 of the corpus, not row 18.
    const c = corpus(400);
    const pool = c.slice(0, 20).filter((_, i) => i % 2 === 0).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served } = await drainTail(pool, c);

    expect(served[0]).toBe(c[1].id);
    expect(served).toEqual(expectedTail(pool, c).slice(0, served.length));
    expect(served.length).toBeGreaterThanOrEqual(100);
  });

  it("starts at the head of the corpus when the three matches sit at rows 30, 60 and 90", async () => {
    // QA's counterexample: the pool's oldest row is 90 rows deep, so anchoring below the pool drops 87 live rows.
    const c = corpus(400);
    const pool = [c[30], c[60], c[90]].map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served } = await drainTail(pool, c);

    expect(served[0]).toBe(c[0].id);
    expect(served).toEqual(expectedTail(pool, c).slice(0, served.length));
    expect(served.length).toBeGreaterThanOrEqual(100);
  });

  it("serves a gap-free run from the head when the pool is the newest contiguous block", async () => {
    const c = corpus(400);
    const pool = c.slice(0, 100).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served } = await drainTail(pool, c);

    expect(served[0]).toBe(c[100].id);
    expect(served).toEqual(expectedTail(pool, c).slice(0, served.length));
    expect(served.length).toBeGreaterThanOrEqual(100);
  });

  it("does not pay a round trip per row when the pool is interleaved through the corpus", async () => {
    // QA's regression: a broad title term interleaves the composed pool at about half density, so every tail
    // window comes back with roughly as many duplicates as fresh rows. A page that lands a few rows short must
    // scale its next window by that ratio, not ask for exactly the shortfall and pay a round trip per row.
    // 200 matched rows interleaved through a 400-row corpus: pages 1-8 are the composed pool, so the tail
    // starts at page 9.
    const c = corpus(400);
    const pool = c.filter((_, i) => i % 2 === 0).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const perPage: number[] = [];
    const served: string[] = [];
    let cursor: string | undefined;
    for (let page = 9; page <= 12; page++) {
      calls.length = 0;
      (globalThis as any).__mockSupabaseClient = fakeClient(pool, c);
      const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page, pageSize: 25, tailCursor: cursor });
      perPage.push(calls.length - 1);
      served.push(...res.jobs.map((j: any) => j.id));
      cursor = res.tailCursor ?? undefined;
      if (!res.hasNextPage) break;
    }

    // Before the ratio scaling this shape cost about a round trip per row: six or more queries per page.
    expect(perPage.every((n) => n <= 3)).toBe(true);
    expect(served).toEqual(expectedTail(pool, c).slice(0, served.length));
  });


  it("continues from the keyset anchor instead of re-reading the newest rows", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, corpus(60));
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const anchor = corpus(60)[21];
    const cursor = `t1|${anchor.posted_at}|${anchor.id}`;

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 2, pageSize: 25, tailCursor: cursor });

    const tailCall = calls[calls.length - 1];
    const keyset = tailCall.ors.find((o) => o.includes("posted_at.lt.")) ?? "";
    expect(keyset).toContain(anchor.posted_at);
    expect(keyset).toContain(anchor.id);
    expect(res.jobs.length).toBe(25);
  });

  it("a tail that cannot run degrades the feed instead of rendering an end of list", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, corpus(60), { message: "canceling statement due to statement timeout" });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 1, pageSize: 25 });

    expect(res.isDegraded).toBe(true);
  });

  it("the tail stops at the card budget", async () => {
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, corpus(400));
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const spent = `t1|2026-11-01T00:00:00.000Z|${uuid(999)}`;

    const res = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 10, pageSize: 25, tailCursor: spent });

    expect(res.jobs.length).toBe(0);
    expect(res.hasNextPage).toBe(false);
    expect(res.tailCursor).toBeUndefined();
  });
});

describe("rows the scorer declined still reach the feed", () => {
  it("keeps them after the scored rows instead of collapsing a pool of 8 to its 3 matches", async () => {
    const pool = [
      ...corpus(3, 0, "Backend Engineer"),
      ...corpus(5, 10, "Warehouse Associate"),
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
