import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

/**
 * A9: a 429 used to land in the same branch as a 503, so the reader's own burst was painted as our outage and the
 * card blamed the jobs directory. The rate limit is now its own answer, and it carries the wait the route asked for
 * (`Retry-After`), so the surface can say the wait and hold its Retry until it passes.
 */
const limited = (retryAfter: string) =>
  new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: 1 }), {
    status: 429,
    headers: { "Retry-After": retryAfter },
  });

const unavailable = (error: string) =>
  new Response(JSON.stringify({ error, jobs: [], totalCount: null }), { status: 503 });

afterEach(() => { vi.unstubAllGlobals(); });

describe("a rate limit is its own answer", () => {
  it("does not spend a second request on a long wait, and carries the wait", async () => {
    const fetchMock = vi.fn(async () => limited("30"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.error).toBe("rate-limited");
    expect(res.failureReason).toBe("rate-limited");
    expect(res.retryAfterMs).toBe(30_000);
    expect(res.isDegraded).toBe(true);
    expect(res.jobs).toEqual([]);
  });

  it("a second 429 keeps the wait it was given", async () => {
    const fetchMock = vi.fn(async () => limited("1"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.error).toBe("rate-limited");
    expect(res.retryAfterMs).toBe(1_000);
  });

  it("does not rename a 503: a failed read stays a failed read", async () => {
    const fetchMock = vi.fn(async () => unavailable("Company preferences unavailable"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(res.error).toBe("degraded");
    expect(res.failureReason).toBe("company-preferences");
    expect(res.retryAfterMs).toBeUndefined();
  });

  it("names the rate limit on the search route too", async () => {
    const fetchMock = vi.fn(async () => limited("30"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(res.error).toBe("rate-limited");
    expect(res.retryAfterMs).toBe(30_000);
  });
});
