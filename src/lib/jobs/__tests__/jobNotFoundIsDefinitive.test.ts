// @vitest-environment jsdom
// Row 27 (job not found): the detail panel used to sit on its skeleton for 0.4 to 0.9 s after the server had
// already answered, and for many seconds in a slower run, because a definitive 200-with-no-rows was not treated as
// definitive. The client fell through to two of its own Supabase queries, neither of which can answer for a guest
// (anon holds no grant on public.jobs, and the jobs_public view filters inactive rows out).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const counters = vi.hoisted(() => ({ from: 0 }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: () => {
      counters.from += 1;
      const b: any = new Proxy({}, { get: (_t, prop) => (prop === "then" ? (res: any) => Promise.resolve({ data: null, error: null }).then(res) : () => b) });
      return b;
    },
  }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { getLiveJobById } from "@/lib/jobs/service";

const realFetch = globalThis.fetch;
let fetched: string[] = [];
afterEach(() => { globalThis.fetch = realFetch; });

const stub = (body: unknown, status = 200) => {
  fetched = [];
  globalThis.fetch = vi.fn(async (input: any) => {
    fetched.push(String(input));
    return new Response(JSON.stringify(body), { status });
  }) as any;
};

beforeEach(() => { counters.from = 0; });

describe("a definitive not-found from the route ends the detail read", () => {
  it("marker present: resolves null with no client-side fallback and no second request", async () => {
    stub({ jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null, jobLookup: "not-found" });
    const job = await getLiveJobById("missing-with-marker", false);
    expect(job).toBeNull();
    expect(fetched.filter((u) => u.includes("/api/jobs/search?id="))).toHaveLength(1);
    expect(counters.from).toBe(0);
  });

  it("marker absent: the fallback still runs, because that answer is ambiguous", async () => {
    stub({ jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null });
    const job = await getLiveJobById("missing-without-marker", false);
    expect(job).toBeNull();
    expect(counters.from).toBeGreaterThan(0);
  });

  it("a returned row is still returned, and never via the fallback", async () => {
    stub({
      jobs: [{
        id: "found-1", title: "Data Analyst", company: "Acme", location: "Remote", category: "data",
        remote: true, country: "IN", type: "full-time", directSource: true, applyUrl: "https://x.invalid/a",
        description: "x", skills: [], status: "active", is_active: true, posted_at: new Date().toISOString(),
      }],
      totalCount: 1, hasNextPage: false, hasMore: false, nextCursor: null, jobLookup: null,
    });
    const job = await getLiveJobById("found-1", false);
    expect(job?.id).toBe("found-1");
    expect(counters.from).toBe(0);
  });
});
