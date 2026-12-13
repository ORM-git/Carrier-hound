import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs, RATE_LIMIT_MAX_WAIT_MS } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

/**
 * Owner, 13 Dec: a rate limit must never be answered with a different list.
 *
 * Both feed routes answer 429 when the caller's own request rate trips the limiter. On the search path that status
 * used to fall through to the public-preview query - a narrower, unranked list served with no notice, which reads as
 * success and is the worst of the three possible answers. The rule now: a `Retry-After` of two seconds or less is
 * waited out and asked once more; anything longer, or a second 429, is the retry card the reader can tap.
 */

const calls = (mock: ReturnType<typeof vi.fn>, path: string) =>
  (mock.mock.calls as unknown as Array<[string]>).map((c) => String(c[0])).filter((u) => u.includes(path));

const ok = (jobs: Array<{ id: string; title: string; company: string }>) =>
  new Response(JSON.stringify({ jobs, totalCount: jobs.length, hasNextPage: false }), { status: 200 });

const limited = (retryAfter?: string) =>
  new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 1 }), {
    status: 429,
    headers: retryAfter === undefined ? undefined : { "Retry-After": retryAfter },
  });

afterEach(() => { vi.unstubAllGlobals(); });

describe("a 429 from the search route", () => {
  it("waits out a short limit and answers with the retry's rows", async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n += 1;
      if (n === 1) return limited("1");
      return ok([{ id: "j1", title: "Analyst", company: "Acme" }]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(calls(fetchMock, "/api/jobs/search").length).toBe(2);
    expect(res.jobs.map((j) => j.id)).toEqual(["j1"]);
    expect(res.isDegraded).toBeFalsy();
  });

  it("does not wait out a long limit: one request, then the retry card", async () => {
    const fetchMock = vi.fn(async () => limited("30"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(calls(fetchMock, "/api/jobs/search").length).toBe(1);
    expect(res.isDegraded).toBe(true);
    expect(res.jobs).toEqual([]);
  });

  it("a second 429 is the retry card, never the public-preview list", async () => {
    const fetchMock = vi.fn(async () => limited("1"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(calls(fetchMock, "/api/jobs/search").length).toBe(2);
    expect(res.isDegraded).toBe(true);
    // The fallback that must not happen: a direct jobs_public read with no notice.
    expect((fetchMock.mock.calls as unknown as Array<[string]>).length).toBe(2);
  });
});

describe("a 429 from the recommended route", () => {
  it("waits out a short limit and answers with the retry's rows", async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n += 1;
      if (n === 1) return limited("1");
      return ok([{ id: "r1", title: "Analyst", company: "Acme" }]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(calls(fetchMock, "/api/jobs/recommended").length).toBe(2);
    expect(res.jobs.map((j) => j.id)).toEqual(["r1"]);
  });

  it("does not spend a second request on a long limit", async () => {
    const fetchMock = vi.fn(async () => limited("30"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(calls(fetchMock, "/api/jobs/recommended").length).toBe(1);
    expect(res.isDegraded).toBe(true);
  });

  it("keeps the wait threshold at two seconds", () => {
    expect(RATE_LIMIT_MAX_WAIT_MS).toBe(2000);
  });
});
