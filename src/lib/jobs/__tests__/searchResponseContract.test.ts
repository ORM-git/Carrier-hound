// The seam that decides "rows or the block": getLiveJobs reading a server response.
//
// Two contracts live here and they are different on purpose, so both are pinned:
//  - /api/jobs/recommended answers 200 with `degraded` set and a full page when the pool query runs long
//    ("never a 5xx for a slow query", route.ts). A response that carries rows must render them.
//  - /api/jobs/search answers 503 when it degrades, and a 200 whose body cannot be read is a failed read of
//    that response: re-read the same URL once, then let the degraded state be the honest one.
//
// Owner-visible rule from QA live on the 11 Dec build: 25 rows in hand, a 200, and the page painted
// "Couldn't load jobs". Rows or the block, nothing in between.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { fixtureJob } from "@/app/jobs/__tests__/jobsHarness";

const realFetch = globalThis.fetch;
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ ...fixtureJob(i + 1) }));

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
/** A 200 whose body does not parse: headers arrive, the body does not survive the trip. */
const truncatedResponse = () => new Response('{"jobs": [', { status: 200, headers: { "content-type": "application/json" } });

let calls: string[] = [];
beforeEach(() => {
  calls = [];
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const searchCall = () => getLiveJobs({ baseUrl: "http://localhost", search: "engineer", pageSize: 25, page: 1 } as any);
const recommendedCall = () => getLiveJobs({ baseUrl: "http://localhost", sortBy: "match", pageSize: 25, page: 1 } as any);

// Owner 11 Dec: a signed-in reader with a resume always takes the search path, and it had no retry on page 1 - one
// transient 503 blanked cards that were already on screen. The retry is bounded (page 1 only, and only for a quick
// 503), so the assertion is on the result the page consumes, never on "the retry ran".
describe("a single 503 on page 1 does not blank the feed", () => {
  it("search: one 503 then a good page renders the rows and no block", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      return n === 1
        ? jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503)
        : jsonResponse({ jobs: rows(25), totalCount: 25, hasNextPage: false, nextCursor: null }, 200);
    }) as any;
    const res = await searchCall();
    expect(res.jobs).toHaveLength(25);
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
  });

  it("search: two 503s in a row end degraded, after exactly one retry", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      return jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503);
    }) as any;
    const res = await searchCall();
    expect(res.isDegraded).toBe(true);
    expect(n).toBe(2);
  });

  // Owner 11 Dec, twice: no slower page. The 3s budget is the only thing enforcing that, so it is pinned here - an
  // unconditional retry would double the worst case, and this case fails if the budget condition is deleted.
  it("search: a 503 that took longer than the 3s budget is not retried - one fetch, degraded", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      globalThis.fetch = vi.fn(async () => {
        n += 1;
        vi.advanceTimersByTime(3500); // the failed attempt itself took 3.5s
        return jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503);
      }) as any;
      const res = await searchCall();
      expect(n).toBe(1);
      expect(res.isDegraded).toBe(true);
      expect(res.jobs).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("search: a 503 inside the budget does retry", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      globalThis.fetch = vi.fn(async () => {
        n += 1;
        if (n === 1) {
          vi.advanceTimersByTime(1200); // inside the budget
          return jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503);
        }
        return jsonResponse({ jobs: rows(25), totalCount: 25, hasNextPage: false, nextCursor: null }, 200);
      }) as any;
      const res = await searchCall();
      expect(n).toBe(2);
      expect(res.jobs).toHaveLength(25);
      expect(res.isDegraded).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("search: a later page keeps the inline retry it already has - no page-1 retry there", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      return jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503);
    }) as any;
    const res = await getLiveJobs({ baseUrl: "http://localhost", search: "engineer", pageSize: 25, page: 2 } as any);
    expect(res.isDegraded).toBe(true);
    expect(n).toBe(1);
  });
});

describe("a response that carries rows renders its rows, degraded or not", () => {
  it("recommended: 200 + degraded + 25 rows renders the rows and no block", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: true, nextCursor: null, degraded: "pool-timeout" }, 200, { "x-cm-degraded": "pool-timeout" })
    ) as any;
    const res = await recommendedCall();
    expect(res.jobs).toHaveLength(25);
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("recommended: 200 + degraded + 25 rows in a 50-row page still renders the rows", async () => {
    // QA's live case: an answer that carries rows, marked degraded because the pool query ran long.
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: true, nextCursor: null, degraded: "pool-timeout" }, 200, { "x-cm-degraded": "pool-timeout" })
    ) as any;
    const res = await getLiveJobs({ baseUrl: "http://localhost", sortBy: "match", pageSize: 50, page: 1 } as any);
    expect(res.jobs).toHaveLength(25);
    expect(res.isDegraded).toBe(false);
  });

  it("recommended: 200 + degraded + no rows still ends in the degraded state (the honest one)", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ jobs: [], totalCount: null, hasNextPage: false, degraded: "pool-timeout" })) as any;
    const res = await recommendedCall();
    expect(res.jobs).toHaveLength(0);
    expect(res.isDegraded).toBe(true);
  });

  it("search: 200 + degraded + rows renders the rows", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ jobs: rows(10), totalCount: null, hasNextPage: false, degraded: "budget" })) as any;
    const res = await searchCall();
    expect(res.jobs).toHaveLength(10);
    expect(res.isDegraded).toBe(false);
  });
});

describe("a 200 whose body cannot be read is a failed read of that response", () => {
  it("re-requests the same URL exactly once and renders the second read's rows", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => (n += 1) === 1 ? truncatedResponse() : jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: false })) as any;
    const res = await searchCall();
    expect(n).toBe(2);
    expect(res.jobs).toHaveLength(25);
    expect(res.isDegraded).toBe(false);
  });

  it("two unreadable reads end in the degraded state, and that state is then honest", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      return truncatedResponse();
    }) as any;
    const res = await searchCall();
    // The count is a bound, not an exact number: a single attempt issues at most two requests (the read and
    // its one re-request), and the outer path may re-issue the attempt once, which is its own business and is
    // pinned elsewhere. What this pins is that a truncated body is never accepted and the end state is honest.
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(4);
    expect(res.isDegraded).toBe(true);
    expect(res.jobs).toHaveLength(0);
  });

  it("an abort does not re-request", async () => {
    const controller = new AbortController();
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      controller.abort(); // the caller changed its mind while the body was being read
      return truncatedResponse();
    }) as any;
    const res = await getLiveJobs({ baseUrl: "http://localhost", search: "engineer", pageSize: 25, page: 1, signal: controller.signal } as any);
    expect(n).toBe(1);
    expect(res.isDegraded).toBe(true);
  });

  it("the healthy path still costs exactly one request", async () => {
    let n = 0;
    globalThis.fetch = vi.fn(async () => {
      n += 1;
      return jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: true });
    }) as any;
    const res = await searchCall();
    expect(n).toBe(1);
    expect(res.jobs).toHaveLength(25);
  });
});
