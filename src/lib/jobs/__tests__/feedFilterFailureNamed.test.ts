import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

/**
 * A2 and A3: the feed route answers 503 for a read it needs to apply the reader's own filters - the company
 * constraints and the experience-years range - and its body names the read. The service used to drop that name and
 * answer the same generic degraded result as an unhandled fault, so the page could only tell the reader "a temporary
 * issue querying the jobs directory" for a failure in a preference read.
 *
 * These pin the wire: the route's name survives the one retry and reaches the caller. The page-level test
 * (feedFilterFailureNamesRead) pins what the reader then sees.
 */
const unavailable = (error: string) =>
  new Response(JSON.stringify({ error, jobs: [], totalCount: null }), { status: 503 });

afterEach(() => { vi.unstubAllGlobals(); });

describe("a 503 that names the read it could not complete", () => {
  it("carries the company-preferences read after the one retry", async () => {
    const fetchMock = vi.fn(async () => unavailable("Company preferences unavailable"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(res.isDegraded).toBe(true);
    expect(res.error).toBe("degraded");
    expect(res.failureReason).toBe("company-preferences");
    expect(res.jobs).toEqual([]);
  });

  it("carries the experience-years read after the one retry", async () => {
    const fetchMock = vi.fn(async () => unavailable("Experience-years preferences unavailable"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(res.failureReason).toBe("experience-years");
  });

  it("keeps an unnamed 503 unnamed, so the generic copy stays honest", async () => {
    const fetchMock = vi.fn(async () => unavailable("Something else went wrong"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(res.isDegraded).toBe(true);
    expect(res.failureReason).toBeNull();
  });
});
