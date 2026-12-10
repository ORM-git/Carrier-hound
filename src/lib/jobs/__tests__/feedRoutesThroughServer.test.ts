// One path for every tier (owner 10 Dec): the feed asks a server route and nothing else. It used to run its own
// jobs_public query in the browser whenever a resume supplied relevance terms - a 1000-row pool with no server
// budget, which is what hit the PostgREST statement timeout on /jobs?country_code=IN and what disagreed with the
// route about which jobs exist. These tests pin the routing, the absence of an entitlement claim, and the fact
// that a degraded answer with no rows is a finished state rather than another thirty seconds of skeletons.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  from: vi.fn(),
  session: vi.fn(async () => ({ data: { session: { access_token: "tok" } } })),
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: (...args: unknown[]) => {
      mock.from(...args);
      throw new Error("the feed must not query a table directly");
    },
    auth: { getSession: mock.session },
  }),
}));

import { getLiveJobs } from "../service";

const realFetch = globalThis.fetch;
const calls: string[] = [];

function respondWith(body: unknown, status = 200) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
  mock.from.mockClear();
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const resume = { skills: ["kotlin"], titles: ["Android Engineer"], updatedAt: "2026-12-01T00:00:00.000Z" } as never;
const prefs = { roles: ["Android Engineer"], categories: ["engineering"] } as never;

describe("the feed is served by the route, for every tier", () => {
  it("match sort with a resume asks /api/jobs/recommended and never queries a table", async () => {
    respondWith({ jobs: [{ id: "11111111-1111-4111-8111-111111111111", title: "Android Engineer" }], totalCount: 1 });
    const res = await getLiveJobs({ sortBy: "match", candidate: resume, preferences: prefs, pageSize: 25, baseUrl: "http://t" });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0], "https://x.test").pathname).toBe("/api/jobs/recommended");
    expect(mock.from).not.toHaveBeenCalled();
    expect(res.jobs).toHaveLength(1);
  });

  it("a non-match sort asks /api/jobs/search", async () => {
    respondWith({ jobs: [], totalCount: 0 });
    await getLiveJobs({ sortBy: "newest", pageSize: 25, baseUrl: "http://t" });
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0], "https://x.test").pathname).toBe("/api/jobs/search");
    expect(mock.from).not.toHaveBeenCalled();
  });

  it("sends no entitlement claim: a client-claimed Pro asks the same question as a guest", async () => {
    respondWith({ jobs: [], totalCount: 0 });
    await getLiveJobs({ sortBy: "match", pageSize: 25, isPro: true, baseUrl: "http://t" });
    const claimed = calls.slice();
    calls.length = 0;
    await getLiveJobs({ sortBy: "match", pageSize: 25, baseUrl: "http://t" });
    expect(calls).toEqual(claimed);
    expect(claimed.join(" ")).not.toMatch(/isPro|entitlement|pro=/i);
  });
});

describe("a degraded answer with no rows is final", () => {
  // The exact body measured on /jobs?country_code=IN: 52 bytes, 200, no rows, a degraded marker.
  const degradedBody = { jobs: [], totalCount: 0, degraded: "pool-timeout" };

  it("returns the degraded state after ONE request, without spending the stall budget on a retry", async () => {
    respondWith(degradedBody);
    const res = await getLiveJobs({ sortBy: "match", pageSize: 25, baseUrl: "http://t" });
    expect(calls).toHaveLength(1);
    expect(res.jobs).toEqual([]);
    expect(res.isDegraded).toBe(true);
    expect(res.error).toBe("degraded");
  });

  it("a degraded answer that carries rows still renders them", async () => {
    respondWith({ jobs: [{ id: "22222222-2222-4222-8222-222222222222", title: "Android Engineer" }], totalCount: 0, degraded: "pool-timeout" });
    const res = await getLiveJobs({ sortBy: "match", pageSize: 25, baseUrl: "http://t" });
    expect(res.jobs).toHaveLength(1);
    expect(res.isDegraded).toBe(true);
  });
});
