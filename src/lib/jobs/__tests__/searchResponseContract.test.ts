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

// The search route's own cuts (24 Dec). A page that stopped short answers 200 with the rows it found, `partial: true`
// and `partialReason` = budget | deadline | ladder, and marks it x-cm-partial. This client read none of it, so a cut
// page rendered as an ordinary list - something wrong presented as right. These pin the path from that answer to the
// notice: the flag that raises it, and the reason that chooses its sentence.
describe("a partial search answer raises the notice above the rows it did find", () => {
  const searchAnswer = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    (globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: true, nextCursor: null, ...body }, 200, headers)
    ) as any);

  it("budget: the rows render, and the answer is marked partial with the route's own reason", async () => {
    searchAnswer({ partial: true, partialReason: "budget" });
    const res = await searchCall();
    expect(res.jobs).toHaveLength(25);
    expect(res.widerSet).toBe(true);
    expect(res.degradedReason).toBe("budget");
    // Rows in hand are the answer: a partial page is a list with a line above it, never the failure block.
    expect(res.isDegraded).toBe(false);
    expect(res.error).toBeUndefined();
  });

  it("ladder: a reason that arrives only on x-cm-partial still raises the notice", async () => {
    searchAnswer({ partial: true }, { "x-cm-partial": "ladder" });
    const res = await searchCall();
    expect(res.widerSet).toBe(true);
    expect(res.degradedReason).toBe("ladder");
  });

  it("deadline: a cut on the handler clock is marked too", async () => {
    searchAnswer({ partial: true, partialReason: "deadline" });
    const res = await searchCall();
    expect(res.widerSet).toBe(true);
    expect(res.degradedReason).toBe("deadline");
  });

  it("an ordinary answer carries no notice, and says no reason", async () => {
    searchAnswer({});
    const res = await searchCall();
    expect(res.jobs).toHaveLength(25);
    expect(res.widerSet).toBeFalsy();
    expect(res.degradedReason).toBeUndefined();
  });

  it("a partial answer with nothing found is the retry card, not a line above an empty list", async () => {
    (globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: [], totalCount: null, hasNextPage: false, nextCursor: null, partial: true, partialReason: "budget" }, 200)
    ) as any);
    const res = await searchCall();
    expect(res.jobs).toHaveLength(0);
    expect(res.isDegraded).toBe(true);
    expect(res.widerSet).toBeFalsy();
  });
});

// The pre-scan budget's own mark (24 Dec): the route names the read it skipped, and the page can only say so if the
// client carries the names through unchanged. A summarised boolean here would reach the reader as "less personalised".
describe("a pre-scan skip is carried to the page by name", () => {
  it("passes the skipped reads through as the route named them", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: false, nextCursor: null, prescanSkipped: ["resume"] }, 200)
    ) as any;
    const res = await searchCall();
    expect(res.prescanSkipped).toEqual(["resume"]);
  });

  it("an answer that skipped nothing carries no list at all", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ jobs: rows(25), totalCount: null, hasNextPage: false, nextCursor: null }, 200)
    ) as any;
    const res = await searchCall();
    expect(res.prescanSkipped).toBeUndefined();
  });
});
