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

describe("a response that carries rows renders its rows, degraded or not", () => {
  it("recommended: 200 + degraded + 25 rows renders the rows and no block", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: true, nextCursor: null, degraded: "pool-timeout" }, 200, { "x-cm-degraded": "pool-timeout" })
    ) as any;
    const res = await recommendedCall();
    expect(res.jobs).toHaveLength(25);
    // The service flag now says "the server answered degraded", rows or not (owner, 14 Dec): a fallback that
    // carries rows is no longer indistinguishable from a normal list. The reader-visible rule this file has
    // always pinned - rows or the block, nothing in between - is enforced where the page decides, on
    // `res.isDegraded && res.jobs.length === 0` (src/app/jobs/page.tsx). Rows in hand still render.
    expect(res.isDegraded).toBe(true);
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
    // The service flag now says "the server answered degraded", rows or not (owner, 14 Dec): a fallback that
    // carries rows is no longer indistinguishable from a normal list. The reader-visible rule this file has
    // always pinned - rows or the block, nothing in between - is enforced where the page decides, on
    // `res.isDegraded && res.jobs.length === 0` (src/app/jobs/page.tsx). Rows in hand still render.
    expect(res.isDegraded).toBe(true);
  });

  it("recommended: 200 + degraded + no rows still ends in the degraded state (the honest one)", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ jobs: [], totalCount: null, hasNextPage: false, degraded: "pool-timeout" })) as any;
    const res = await recommendedCall();
    expect(res.jobs).toHaveLength(0);
    expect(res.isDegraded).toBe(true);
  });

  // Main, 19 Dec 2026: the rows render AND the state travels. The old assertion here was isDegraded === false, which
  // is what made a rows-carrying degraded search answer render as an ordinary list - or, through the error flag, as
  // "Couldn't load jobs" over rows we had in hand. Both are lies to the reader; the recommended path already carried
  // the state and this path now does too.
  it("search: 200 + degraded + rows renders the rows and carries the state", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ jobs: rows(10), totalCount: null, hasNextPage: false, degraded: "budget" })) as any;
    const res = await searchCall();
    expect(res.jobs).toHaveLength(10);
    expect(res.isDegraded).toBe(true);
    expect(res.degradedReason).toBe("budget");
    // With rows in hand the answer is not a failed request: the page renders the list with the notice instead of the
    // "Couldn't load jobs" block.
    expect(res.error).toBeUndefined();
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
