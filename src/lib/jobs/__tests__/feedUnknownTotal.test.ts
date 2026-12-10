// Owner 10 Dec: a degraded answer carries no total, and the rows we happen to hold are not a total
// either. The client must keep it unknown (null) and show no count, never substitute a row count.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));
afterEach(() => { vi.unstubAllGlobals(); });

const row = (i: number) => ({
  id: `j-${i}`, title: `Job ${i}`, company: "Fixture", location: "Remote", date: "", salary: "",
  category: "engineering", remote: true, country: "", type: "Full-time", directSource: true,
  applyUrl: "", description: "", skills: [],
});

const run = async (body: unknown) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
};

describe("an unknown total is never replaced with a row count", () => {
  it("degraded answer with a full page and no total: total stays unknown", async () => {
    // A full page so the client keeps the list instead of retrying into the degraded state.
    const jobs = Array.from({ length: 30 }, (_, i) => row(i));
    const r = await run({ jobs, totalCount: null, degraded: "pool-timeout", hasNextPage: true });
    expect(r.jobs.length).toBeGreaterThan(0);
    expect(r.totalCount).toBeNull();
  });

  it("healthy answer keeps the server's number", async () => {
    const r = await run({ jobs: [row(1), row(2)], totalCount: 259 });
    expect(r.totalCount).toBe(259);
  });

  it("no count is shown when the total is unknown, and the real one still shows", () => {
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: null, loaded: 10 })).toBeNull();
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: 259, loaded: 10 })).toBe(30);
  });
});
