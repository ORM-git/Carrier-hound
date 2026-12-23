import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The feed used to end at the last match. Three separate reasons, pinned here:
//  1. the continuation re-read the same newest window every page, so dedupe appended nothing;
//  2. a failed continuation was swallowed and rendered as "end of list";
//  3. past the composed pool the list simply stopped, because there was nothing to page into.
//
// The shape these tests pin: the composed pool is the ranked matches plus the same corpus read without the
// relevance gate (still gated on seniority, country, location and salary), and past that pool the tail walks
// the corpus with a keyset on (posted_at, id). The composed pool's own read is bounded at 1000 rows, so a
// corpus larger than that is where the tail exists.

const POOL_READ = 1000; // CLIENT_MATCH_POOL: how much of the corpus the composed pool reads
const SESSION_BOUND = 20000; // TAIL_SESSION_CARD_BOUND: the furthest one session may walk past the composed pool

const calls: Array<{ ors: string[]; range: number[] | null }> = [];

/**
 * A PostgREST stand-in that answers the three query shapes this branch makes, in the order a request makes
 * them: the title-match pool (carries the title `or`), the continuation read (no keyset, once per request),
 * and the tail (carries the keyset `or`).
 */
function fakeClient(poolRows: any[], corpusRows: any[], tailError: any = null) {
  let continuationDone = false;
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
        // The pool and tail reads ask for N rows with .limit(N) instead of .range(0, N-1) (#1595).
        limit(n: number) { range = [0, n - 1]; return b; },
        then(res: any, rej: any) {
          calls.push({ ors: [...ors], range });
          const asked = range ? range[1] - range[0] + 1 : 25;
          const isPool = ors.some((o) => o.includes("title.ilike"));
          if (isPool) {
            return Promise.resolve({ data: poolRows, error: null, count: poolRows.length }).then(res, rej);
          }
          const keyset = ors.find((o) => o.includes("posted_at.lt.")) ?? "";
          if (!keyset && !continuationDone) {
            continuationDone = true;
            return Promise.resolve({ data: corpusRows.slice(0, asked), error: null, count: 0 }).then(res, rej);
          }
          if (tailError) return Promise.resolve({ data: null, error: tailError, count: 0 }).then(res, rej);
          // Apply the keyset the way PostgREST would: rows strictly older than the anchor, in corpus order.
          const m = keyset.match(/id\.lt\.([0-9a-f-]{36})/);
          const start = m ? corpusRows.findIndex((r) => r.id === m[1]) + 1 : 0;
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

/** One page of the feed with its own client, the way each page is its own server request. */
async function page(pool: any[], c: any[], pageNo: number, cursor?: string) {
  calls.length = 0;
  (globalThis as any).__mockSupabaseClient = fakeClient(pool, c);
  const { getLiveJobs } = await import("@/lib/jobs/service");
  const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page: pageNo, pageSize: 25, tailCursor: cursor });
  return { res, tailQueries: Math.max(0, calls.filter((x) => x.ors.some((o) => o.includes("posted_at.lt.")) || !x.ors.some((o) => o.includes("title.ilike"))).length - 1) };
}

/** Pages from the first tail page onward until the feed ends, or the page limit is reached. */
async function drainTail(pool: any[], c: any[], maxPages = 21) {
  const firstTailPage = Math.floor(POOL_READ / 25) + 1;
  const served: string[] = [];
  const perPage: number[] = [];
  const hasNext: boolean[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (let p = firstTailPage; p < firstTailPage + maxPages; p++) {
    const { res, tailQueries } = await page(pool, c, p, cursor);
    served.push(...res.jobs.map((j: any) => j.id));
    perPage.push(tailQueries);
    hasNext.push(Boolean(res.hasNextPage));
    cursor = res.tailCursor ?? undefined;
    pages++;
    if (!res.hasNextPage) break;
  }
  return { served, perPage, hasNext, pages, ended: pages < maxPages };
}

const matchedPool = corpus(3, 0, "Backend Engineer");

beforeEach(() => { calls.length = 0; });
afterEach(() => { delete (globalThis as any).__mockSupabaseClient; });

describe("the feed continues past the matched pool", () => {
  it("fills the page from the composed pool, and the tail is what hands back a cursor", async () => {
    const c = corpus(1400);
    const { res } = await page(matchedPool, c, 1);
    expect(res.jobs.length).toBe(25);
    expect(res.hasNextPage).toBe(true);
    expect(res.totalCount).toBe(3);

    const firstTail = Math.floor(POOL_READ / 25) + 1;
    const tail = await page(matchedPool, c, firstTail);
    expect(tail.res.jobs.length).toBe(25);
    expect(tail.res.jobs[0].id).toBe(c[POOL_READ].id);
    expect(tail.res.tailCursor!.startsWith("t1|")).toBe(true);
    expect(tail.res.hasNextPage).toBe(true);
  });

  it("walks the composed pool and then the tail with no gap and no repeat", async () => {
    const c = corpus(1400);
    const pool = c.slice(0, 20).filter((_, i) => i % 2 === 0).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served, perPage } = await drainTail(pool, c);

    // Every row served is a corpus row, in corpus order, and none twice.
    const order = new Map(c.map((r, i) => [r.id, i]));
    const indices = served.map((id) => order.get(id)!);
    expect(indices.every((n) => n !== undefined)).toBe(true);
    expect(new Set(served).size).toBe(served.length);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
    // The tail opens at the first corpus row the composed pool never read.
    expect(indices[0]).toBe(POOL_READ);
    // ...and runs gap-free from there to the end of the corpus, not to a card count.
    expect(indices).toEqual(Array.from({ length: served.length }, (_, i) => POOL_READ + i));
    expect(served.length).toBe(c.length - POOL_READ);
    expect(perPage.every((n) => n <= 3)).toBe(true);
  });

  it("opens the tail at the head of what the pool did not read when the three matches sit at rows 30, 60 and 90", async () => {
    // QA's counterexample: a pool whose oldest row is 90 rows deep. Anchoring the tail below the pool skipped
    // every row between it and the pool's oldest row. The tail must open on corpus row 1000 instead.
    const c = corpus(1400);
    const pool = [c[30], c[60], c[90]].map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served } = await drainTail(pool, c);

    expect(served[0]).toBe(c[POOL_READ].id);
    const order = new Map(c.map((r, i) => [r.id, i]));
    expect(served.map((id) => order.get(id))).toEqual(Array.from({ length: served.length }, (_, i) => POOL_READ + i));
  });

  it("opens the tail at row 1000 when the pool is the newest contiguous block", async () => {
    const c = corpus(1400);
    const pool = c.slice(0, 100).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served } = await drainTail(pool, c);

    expect(served[0]).toBe(c[POOL_READ].id);
    expect(new Set(served).size).toBe(served.length);
  });

  it("does not pay a round trip per row when the pool is interleaved through the corpus", async () => {
    // QA's regression: a broad title term interleaves the matched rows at about half density. A page that lands
    // a few rows short must scale its next window by the ratio of rows read to rows usable, not ask for exactly
    // the shortfall and pay a round trip per row.
    const c = corpus(1400);
    const pool = c.slice(0, POOL_READ).filter((_, i) => i % 2 === 0).map((r) => ({ ...r, title: "Backend Engineer" }));
    const { served, perPage } = await drainTail(pool, c);

    expect(perPage.every((n) => n <= 3)).toBe(true);
    const order = new Map(c.map((r, i) => [r.id, i]));
    expect(served.map((id) => order.get(id))).toEqual(Array.from({ length: served.length }, (_, i) => POOL_READ + i));
  });

  it("walks past where the 200-card budget used to stop, with no gap and no repeat", async () => {
    // Owner, 12 Dec: "unlimited jobs". The old cap ended the list 200 cards past the composed pool, which is
    // 8 pages at the default size - a wall a reader reaches. This walk crosses 1,200 cards, six times further
    // than the old budget allowed, and asserts the list is still continuous and still has a next page there.
    // Asserting the served length alone would only prove the new constant exists; the property is that the
    // rows keep coming, in order, one after the other.
    const c = corpus(2600);
    const { served, hasNext } = await drainTail(matchedPool, c, 50);

    const order = new Map(c.map((r, i) => [r.id, i]));
    expect(new Set(served).size).toBe(served.length);
    expect(served.length).toBeGreaterThan(1200);
    expect(served.map((id) => order.get(id))).toEqual(Array.from({ length: served.length }, (_, i) => POOL_READ + i));
    // The page that serves the 1,200th card still reports more, so the client keeps asking.
    expect(hasNext[Math.floor(1200 / 25) - 1]).toBe(true);
  });

  it("stops at the session bound, which sits two orders past where the old one did", async () => {
    // The bound is a ceiling against one session draining the corpus, not the reader's end. The page that
    // starts at the bound itself serves nothing and ends the list; the page just inside it still serves.
    const c = corpus(21500);
    // The first page whose offset reaches the bound: (page - 1) * 25 - POOL_READ === SESSION_BOUND.
    const atBoundPage = (POOL_READ + SESSION_BOUND) / 25 + 1;
    const insidePage = atBoundPage - 1;
    const insideFrom = (insidePage - 1) * 25;
    // One page before the bound: it serves, and it still says there is more.
    const beforeFrom = insideFrom - 25;
    const before = await page(matchedPool, c, insidePage - 1, `t1|${c[beforeFrom - 1].posted_at}|${c[beforeFrom - 1].id}`);
    expect(before.res.jobs.length).toBe(25);
    expect(before.res.hasNextPage).toBe(true);

    // The last page the bound allows: it serves a full page, and that is where the session stops.
    const inside = await page(matchedPool, c, insidePage, `t1|${c[insideFrom - 1].posted_at}|${c[insideFrom - 1].id}`);
    expect(inside.res.jobs.length).toBe(25);
    expect(inside.res.hasNextPage).toBe(false);

    // Past it: nothing, and no next page.
    const atBound = await page(matchedPool, c, atBoundPage, `t1|${c[insideFrom + 24].posted_at}|${c[insideFrom + 24].id}`);
    expect(atBound.res.jobs.length).toBe(0);
    expect(atBound.res.hasNextPage).toBe(false);
  });

  it("continues from the keyset anchor instead of re-reading the newest rows", async () => {
    const c = corpus(1400);
    const anchor = c[1049];
    const { res } = await page(matchedPool, c, 42, `t1|${anchor.posted_at}|${anchor.id}`);

    const keyset = calls[calls.length - 1].ors.find((o) => o.includes("posted_at.lt.")) ?? "";
    expect(keyset).toContain(anchor.posted_at);
    expect(keyset).toContain(anchor.id);
    expect(res.jobs.length).toBe(25);
    expect(res.jobs[0].id).toBe(c[1050].id);
  });

  it("advances the cursor past the windows the gate allows nothing in, instead of rescanning them", async () => {
    // With the gate on, a window can return rows and have none the gate allows. Here every corpus row is a
    // junior title and the candidate is a director, so the seniority filter declines all of them. The page has
    // nothing to show, and the corpus is long enough that the walk runs into its attempt cap rather than the
    // end, which is the case that used to rescan the same 60,000 rows on the next request.
    const director = { roles: ["Backend Engineer"], experienceLevel: "director" } as any;
    // The first 1000 rows pass the gate, so the composed pool is full and page 41 is the first tail page.
    // Everything below them is a junior title, which the director candidate's seniority filter declines.
    const c = [...corpus(1000, 0, "Senior Accountant"), ...corpus(69000, 1000, "Junior Accountant")];
    const { rankContinuation } = await import("@/lib/jobs/recommendations");
    expect(rankContinuation(c.slice(1000, 1025), director, Date.now())).toHaveLength(0);

    calls.length = 0;
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, c);
    const { getLiveJobs } = await import("@/lib/jobs/service");
    const firstTail = Math.floor(POOL_READ / 25) + 1;
    const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences: director, page: firstTail, pageSize: 25 });

    expect(res.jobs).toHaveLength(0);
    expect(res.hasNextPage).toBe(true);
    const cursor = String(res.tailCursor ?? "");
    expect(cursor.startsWith("t1|")).toBe(true);
    // The cursor sits at the last row the walk read, deep into the corpus, not at the anchor it started from.
    const order = new Map(c.map((r, i) => [r.id, i]));
    const reached = order.get(cursor.split("|")[2]);
    expect(reached).toBeGreaterThan(50000);
  });

  it("a tail that cannot run degrades the feed instead of rendering an end of list", async () => {
    calls.length = 0;
    (globalThis as any).__mockSupabaseClient = fakeClient(matchedPool, corpus(1400), { message: "canceling statement due to statement timeout" });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res: any = await getLiveJobs({ sortBy: "match", candidate, preferences, page: 41, pageSize: 25 });

    expect(res.isDegraded).toBe(true);
  });
});

describe("the tail starts where the continuation stopped", () => {
  const director = { roles: ["Backend Engineer"], experienceLevel: "director" } as any;
  /** 1000 rows the director's gate declines, then 200 it allows, so the tail's first window is usable. */
  const juniorThenSenior = () => [
    ...corpus(1000, 10, "Junior Accountant"),
    ...corpus(200, 1010, "Senior Accountant"),
  ];
  /** 6000 rows the gate declines below the anchor, so the tail's ask doubles all the way to its cap. */
  const deepDeclined = () => [
    ...corpus(1000, 10, "Junior Accountant"),
    ...corpus(5000, 1010, "Warehouse Associate"),
    ...corpus(200, 6010, "Senior Accountant"),
  ];

  const load = async (pool: any[], c: any[], pageNo: number, cursor?: string) => {
    calls.length = 0;
    (globalThis as any).__mockSupabaseClient = fakeClient(pool, c);
    const { getLiveJobs } = await import("@/lib/jobs/service");
    return (await getLiveJobs({
      sortBy: "match",
      candidate: director,
      preferences: director,
      page: pageNo,
      pageSize: 25,
      tailCursor: cursor,
    })) as any;
  };

  it("a full pool costs one read", async () => {
    const full = corpus(1000, 0, "Backend Engineer");
    const res = await load(full, full, 1);
    expect(res.jobs.length).toBe(25);
    expect(calls.length).toBe(1);
  });

  it("a thin pool reads the pool, the continuation, and one window below it, never the top again", async () => {
    const pool = corpus(2, 0, "Backend Engineer");
    const res = await load(pool, juniorThenSenior(), 1);
    expect(res.jobs.length).toBe(25);
    // pool, continuation, one tail window: the window that used to be spent re-reading the continuation's
    // own 1000 rows is gone.
    expect(calls.length).toBe(3);
    expect(calls[2].ors.some((o) => o.includes("posted_at.lt."))).toBe(true);
  });

  it("serves exactly the ids the top-down walk reached after skipping the duplicates", async () => {
    const pool = corpus(2, 0, "Backend Engineer");
    const c = juniorThenSenior();
    const res = await load(pool, c, 1);
    // Today's path walked from the newest row, dropped every row the continuation had already returned, and
    // then served the first rows that passed the gate. Those are the first 23 rows below the continuation's
    // window, which is where the anchor now starts.
    const expected = [...pool.map((r) => r.id), ...c.slice(1000, 1023).map((r) => r.id)];
    expect(res.jobs.map((j: any) => j.id)).toEqual(expected);
  });

  it("keeps the anchor when the ask grows to its 1000-row cap on a later window", async () => {
    const pool = corpus(2, 0, "Backend Engineer");
    const res = await load(pool, deepDeclined(), 1);
    const tailReads = calls.slice(2);
    // Every window after the anchor is a keyset read. The ask doubles while the windows come back unusable
    // and reaches the 1000-row cap, and none of those windows is allowed to restart at offset 0.
    expect(tailReads.length).toBeGreaterThan(1);
    expect(tailReads.every((x) => x.ors.some((o) => o.includes("posted_at.lt.")))).toBe(true);
    expect(tailReads.some((x) => x.range && x.range[0] === 0 && x.range[1] === 999)).toBe(true);
    expect(res.jobs.length).toBe(25);
  });

  it("a later page asked for without a cursor still starts below the continuation", async () => {
    const pool = corpus(2, 0, "Backend Engineer");
    const c = [...corpus(1000, 10, "Junior Accountant"), ...corpus(10, 1010, "Senior Accountant")];
    const res = await load(pool, c, 2);
    const tailReads = calls.slice(2);
    expect(tailReads.length).toBeGreaterThan(0);
    expect(tailReads.every((x) => x.ors.some((o) => o.includes("posted_at.lt.")))).toBe(true);
    expect(res.jobs.length).toBeGreaterThanOrEqual(0);
  });
});
