// @vitest-environment jsdom
// The recommended feed must CARRY the job-function pick (24 Dec 2026).
//
// Live on careermonke.com: the URL carried jobFunctionPill=Clinical Research Associate, the list came back
// unfiltered, and the request the page made was /api/jobs/recommended with countryCode and jobType only. The route has
// read all three params since 20 Dec; the recommended branch of the request builder never set them, so a pill pick
// reached the URL and stopped there. The page-level cell could not catch it because it records the options object,
// which carried the pick all along - the loss was one layer below, in the query string.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchUrls: string[] = [];

vi.mock("@/lib/auth/session", () => ({
  sessionAccessToken: async () => "token",
  getSession: async () => ({ user: { id: "u-1" }, access_token: "token" }),
}));

import { getLiveJobs } from "@/lib/jobs/service";

beforeEach(() => {
  fetchUrls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any) => {
      fetchUrls.push(String(url?.url ?? url));
      return new Response(JSON.stringify({ jobs: [], hasNextPage: false, totalCount: 0 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("the recommended request carries the job function", () => {
  it("sends jobFunctionPill on the ranked path, not only on search", async () => {
    await getLiveJobs({
      page: 1,
      pageSize: 25,
      sortBy: "match",
      jobFunctionCategory: "",
      jobFunctionSection: "",
      jobFunctionPill: "Clinical Research Associate",
      candidate: null,
      preferences: null,
    });

    const recommended = fetchUrls.find((u) => u.includes("/api/jobs/recommended"));
    expect(recommended, `no recommended request; saw ${fetchUrls.join(", ")}`).toBeTruthy();
    const params = new URL(String(recommended), "https://careermonke.com").searchParams;
    expect(params.get("jobFunctionPill")).toBe("Clinical Research Associate");
  });
});
