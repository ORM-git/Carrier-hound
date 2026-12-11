// Owner report 11 Dec (signed in as a Pro user, one category, sort Recommended: "Couldn't load jobs").
//
// A match-sort feed with a confirmed resume used to be ranked in the browser over a 1000-row jobs_public pool
// plus an exact count. That read measured 9-15s against the view's 15s statement timeout, so a cut turned the
// feed into the error card. It now goes to /api/jobs/recommended with candidate=1: the route reads the user's
// confirmed candidate profile and ranks with the same answersFromCandidate the page used.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

// The browser pool must not run at all for a resume feed: any use of the supabase client here is the old path.
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => { throw new Error("the browser jobs_public pool must not run for a resume feed"); },
}));

afterEach(() => { vi.unstubAllGlobals(); });

const candidate = {
  name: "Test User",
  email: "t@example.com",
  phone: "",
  headline: "Backend engineer",
  summary: "",
  skills: ["Python", "PostgreSQL"],
  experience: [{ id: "e1", company: "Acme", role: "Backend Engineer", startDate: "2020-01", endDate: "", bullets: [] }],
  education: [],
  certifications: [],
  updatedAt: "2026-12-01T00:00:00Z",
  confirmedAt: "2026-12-01T00:00:00Z",
};

const urls: string[] = [];
const stubFetch = (body: unknown, status = 200) => {
  urls.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }));
};

describe("a resume feed ranks on the server, not in the browser", () => {
  it("asks /api/jobs/recommended with candidate=1 and never reads jobs_public", async () => {
    stubFetch({ jobs: [], totalCount: null, hasNextPage: false });
    await getLiveJobs({ baseUrl: "http://t", sortBy: "match", candidate: candidate as any });
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]);
    expect(url.pathname).toBe("/api/jobs/recommended");
    expect(url.searchParams.get("candidate")).toBe("1");
    expect(url.searchParams.get("page")).toBe("1");
  });

  it("carries the filter the user set, so the server applies it as a hard filter", async () => {
    stubFetch({ jobs: [], totalCount: null, hasNextPage: false });
    await getLiveJobs({ baseUrl: "http://t", sortBy: "match", category: "engineering", candidate: candidate as any });
    const url = new URL(urls[0]);
    expect(url.searchParams.get("category")).toBe("engineering");
  });

  it("without a resume the same route is asked without candidate=1 (unchanged)", async () => {
    stubFetch({ jobs: [], totalCount: null, hasNextPage: false });
    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(new URL(urls[0]).searchParams.get("candidate")).toBeNull();
  });
});
