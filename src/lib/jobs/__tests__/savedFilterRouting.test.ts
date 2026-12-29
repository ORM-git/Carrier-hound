// A reader whose filters come from their saved profile (country, job type, work model, level, location, remote-only,
// category, date window) used to stay on the browser pool path: none of those is in hasServerFilter, so the client
// fetched up to 1000 jobs_public rows and ranked them in the browser - measured at 5.2 s for one pool query on
// 12 Dec, against 0.35-0.5 s warm on the server route. They now go to /api/jobs/recommended, which ranks the reader
// server-side with the resume it loads itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

const candidate = { resumeProfile: { titles: ["Frontend Developer"], skills: ["React"], yearsExperience: 6 } } as any;
const preferences = { roles: ["Frontend Developer"], experienceLevel: "mid", locations: ["India"], employmentTypes: [], country: "IN" } as any;

let urls: string[] = [];
let fetchMock: any;
const originalFetch = globalThis.fetch;

const recommendedBody = (n: number) => ({
  jobs: Array.from({ length: n }, (_, i) => ({
    id: `job-${i}`,
    title: `Role ${i}`,
    company: "Acme",
    location: "Bengaluru, India",
    salary: "",
    matchScore: 60 + i * 3, // varied, so a generic pool would be visible
    scoreRevision: 1,
    countryCode: "IN",
  })),
  totalCount: null, // FEED_NO_COUNT: no exact count
  hasNextPage: true,
  isPro: false,
});

beforeEach(() => {
  urls = [];
  fetchMock = vi.fn(async (input: any) => {
    const url = typeof input === "string" ? input : input.url;
    urls.push(url);
    if (url.includes("/api/jobs/recommended")) return new Response(JSON.stringify(recommendedBody(25)), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/api/jobs/search")) return new Response(JSON.stringify({ jobs: [], totalCount: 0, hasNextPage: false }), { status: 200, headers: { "content-type": "application/json" } });
    throw new Error(`unexpected fetch ${url}`);
  });
  globalThis.fetch = fetchMock as any;
});
afterEach(() => { globalThis.fetch = originalFetch; });

const call = () => getLiveJobs({
  baseUrl: "http://localhost",
  sortBy: "match",
  page: 1,
  pageSize: 25,
  candidate,
  preferences,
  countryCode: "IN",
  jobType: "full-time",
} as any);

describe("a saved-filter reader with a resume", () => {
  it("calls the server route and never queries jobs_public from the client", async () => {
    await call();
    expect(urls.some((u) => u.includes("/api/jobs/recommended"))).toBe(true);
    expect(urls.some((u) => u.includes("/api/jobs/search"))).toBe(false);
    expect(urls.some((u) => u.includes("jobs_public"))).toBe(false);
    expect(urls.some((u) => u.includes("supabase"))).toBe(false);
  });

  it("sends the reader's filters so the server can apply them", async () => {
    await call();
    const url = urls.find((u) => u.includes("/api/jobs/recommended"))!;
    // Both spellings, on purpose (29 Dec 2026): `countryCode` scopes the feed, `country_code` is what the route's
    // strict filter reads, and dropping the second was measured to let worldwide-remote rows into a country-filtered
    // page (5 rows where the page had 3). This cell keeps pinning that the reader's country reaches the server.
    expect(url).toContain("countryCode=IN");
    expect(url).toContain("country_code=IN");
    expect(url).toContain("jobType=full-time");
    expect(url).toContain("page=1");
  });

  it("comes back ranked, not generic: varied scores, a real page, no exact count", async () => {
    const res = await call();
    const scores = res.jobs.map((j: any) => j.matchScore);
    expect(res.jobs.length).toBeGreaterThan(0); // saved preferences rank, they do not collapse the page
    expect(new Set(scores).size).toBeGreaterThan(1); // a generic newest-first pool would be uniform
    expect(res.totalCount).toBeNull(); // the route answers no count at all
  });
});
