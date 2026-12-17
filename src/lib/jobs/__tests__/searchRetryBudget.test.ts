/**
 * The page-1 503 retry has a budget, and this pins it from both sides.
 *
 * The retry itself is main's (ea2352fb0): one 503 on page 1 is re-requested once, because a single blip must not turn
 * into "Couldn't load jobs". What is not free is a 503 that already took a long time: re-requesting it doubles the
 * worst-case wait for the reader who has waited longest, and the owner's constraint is no 503s and no slower page. So a
 * 503 that comes back inside SEARCH_503_RETRY_BUDGET_MS is retried, and a slower one is answered degraded.
 *
 * The clock is stubbed rather than waited on: each stubbed fetch advances it by however long that attempt "took".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { fixtureJob } from "@/app/jobs/__tests__/jobsHarness";

const realFetch = globalThis.fetch;
const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ ...fixtureJob(i + 1) }));

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A 503, in the shape the search route sends when it degrades. */
const degraded503 = () => jsonResponse({ degraded: true, jobs: [], totalCount: null }, 503);

let calls = 0;
/** Every URL the code asked for, in order: when a count is wrong, this is what says which request was the extra one. */
let seen: string[] = [];
/** Requests to the search route itself. The preview fallback reads Supabase, a different URL, and is not a retry. */
const searchRequests = () => seen.filter((u) => u.includes("/api/jobs/search")).length;
let clock = 1_700_000_000_000;

/**
 * Every stubbed request advances the fake clock by `elapsedMs`, so "how long did that attempt take" is controllable.
 * The clock is vitest's rather than a Date.now spy: setSystemTime is the only way to be sure of what the code under
 * test reads, and a spy is silently bypassed if anything in the environment has already installed fake timers.
 */
function stubFetch(answers: Array<{ elapsedMs: number; make: () => Response }>) {
  globalThis.fetch = vi.fn(async (input: any) => {
    const answer = answers[Math.min(calls, answers.length - 1)];
    calls++;
    seen.push(typeof input === "string" ? input : (input?.url ?? String(input)));
    clock += answer.elapsedMs;
    return answer.make();
  }) as any;
}

const searchCall = () => getLiveJobs({ baseUrl: "http://localhost", search: "engineer", pageSize: 25, page: 1 } as any);

// Date.now is assigned, not spied: the code under test reads the global directly, and an assignment survives whatever
// timer machinery the environment has installed, which a spy does not (this case passed locally with a spy and failed
// in CI, which is the only reason it is written this way).
const realNow = Date.now;
beforeEach(() => {
  calls = 0;
  seen = [];
  clock = 1_700_000_000_000;
  Date.now = () => clock;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
});

describe("the page-1 503 retry has a time budget", () => {
  it("a fast 503 is retried, and the reader gets the recovered page", async () => {
    // 400ms then a good page: well inside the 3s budget, so the retry runs and the reader sees rows.
    stubFetch([
      { elapsedMs: 400, make: degraded503 },
      { elapsedMs: 400, make: () => jsonResponse({ jobs: rows(25), totalCount: 25, hasNextPage: false, nextCursor: null }) },
    ]);

    const res = await searchCall();

    // Only the search route counts: a 503 that is not retried falls into the public-preview query, which is a
    // Supabase read, not a second search request.
    expect(searchRequests(), `requests: ${seen.join(" | ")}`).toBe(2);
    expect(res.isDegraded).toBe(false);
    expect(res.jobs).toHaveLength(25);
  });

  it("a slow 503 that names itself degraded is answered at once, without the browser's own preview query", async () => {
    // 17 Dec, live: the search route answered 503 with x-cm-degraded after 6,685ms and the page was still on its
    // skeletons 14.6s later, because a slow 503 skips the retry above and fell through to the jobs_public preview query
    // - a second round trip on the slowest path, and a wider list when it answers. The route has already said what
    // happened; reading it again in the browser is not a second opinion.
    stubFetch([
      { elapsedMs: 3500, make: () => new Response(JSON.stringify({ degraded: true, jobs: [], totalCount: null }), { status: 503, headers: { "content-type": "application/json", "x-cm-degraded": "query-timeout" } }) },
      { elapsedMs: 200, make: () => jsonResponse({ jobs: rows(25), totalCount: 25 }) },
    ]);

    // The preview query is a Supabase read, so the client needs a URL to build one. Without this the fallback cannot
    // run at all and the test would pass for the wrong reason - it did, on the first attempt.
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";

    const res = await searchCall();

    expect(searchRequests(), `requests: ${seen.join(" | ")}`).toBe(1);
    expect(seen.filter((u) => u.includes("jobs_public")).length, `preview reads: ${seen.join(" | ")}`).toBe(0);
    expect(res.isDegraded).toBe(true);
    expect(res.jobs).toHaveLength(0);
  });

  it("a slow 503 is not retried: the reader is not made to wait twice for the same answer", async () => {
    // 3.5s then a good page. The retry would have recovered it, but the first attempt already spent the budget, so
    // the honest answer is the degraded state and one request, not two and 7s.
    stubFetch([
      { elapsedMs: 3500, make: degraded503 },
      { elapsedMs: 400, make: () => jsonResponse({ jobs: rows(25), totalCount: 25, hasNextPage: false, nextCursor: null }) },
    ]);

    const res = await searchCall();

    expect(searchRequests(), `requests: ${seen.join(" | ")}`).toBe(1);
    expect(res.isDegraded).toBe(true);
    expect(res.jobs).toHaveLength(0);
  });
});
