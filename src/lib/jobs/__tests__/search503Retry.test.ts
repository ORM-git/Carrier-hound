import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

const searchCalls = (mock: ReturnType<typeof vi.fn>) =>
  (mock.mock.calls as unknown as Array<[string]>)
    .map((c) => String(c[0]))
    .filter((u) => u.includes("/api/jobs/search"));

describe("a 503 from the search route", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("is retried once when the route stamps it retryable: one blip does not become a degraded feed", async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n += 1;
      if (n === 1)
        return new Response(JSON.stringify({ degraded: true, jobs: [], totalCount: null, retryable: true }), { status: 503 });
      return new Response(
        JSON.stringify({ jobs: [{ id: "j1", title: "Analyst", company: "Acme" }], totalCount: 1, hasNextPage: false }),
        { status: 200 }
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchCalls(fetchMock).length).toBe(2);
    expect(res.jobs.map((j) => j.id)).toEqual(["j1"]);
    expect(res.isDegraded).toBeFalsy();
  });

  it("a second 503 is not retried again: two requests, then the ordinary fallback decides", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ degraded: true, jobs: [], totalCount: null, retryable: true }), { status: 503 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchCalls(fetchMock).length).toBe(2);
    expect(res.isDegraded).toBe(true);
  });

  it("is not retried when the route says it is not the retryable kind", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ degraded: true, jobs: [], totalCount: null, retryable: false }), { status: 503 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchCalls(fetchMock).length).toBe(1);
    expect(res.isDegraded).toBe(true);
  });

  it("is not retried when the body carries no retryable flag at all", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ degraded: true, jobs: [], totalCount: null }), { status: 503 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    expect(searchCalls(fetchMock).length).toBe(1);
    expect(res.isDegraded).toBe(true);
  });
});
