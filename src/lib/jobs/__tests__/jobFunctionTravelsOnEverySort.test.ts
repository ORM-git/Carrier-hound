// @vitest-environment jsdom
// A job-function pick is part of the question on every sort (audit, 25 Dec 2026).
//
// Live on careermonke.com: with the Product chip active, "Most recent" showed jobs from every function. The search
// branch of the request builder never set jobFunctionCategory / Section / Pill, so /api/jobs/search was asked for the
// whole corpus. And a pick alone did not count as a server filter, so a reader with a profile could be answered by the
// browser pool, which reads jobs_public and has no job_function columns at all.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fetchUrls: string[] = [];
const preview = vi.hoisted(() => ({ froms: [] as string[] }));

vi.mock("@/lib/auth/session", () => ({
  sessionAccessToken: async () => "token",
  getSession: async () => ({ user: { id: "u-1" }, access_token: "token" }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: (table: string) => {
      preview.froms.push(table);
      throw new Error("FIXTURE: the browser pool must not answer a job-function pick");
    },
  }),
}));

import { getLiveJobs } from "@/lib/jobs/service";

beforeEach(() => {
  fetchUrls.length = 0;
  preview.froms.length = 0;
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

const paramsOf = (needle: string) => {
  const url = fetchUrls.find((u) => u.includes(needle));
  expect(url, `no ${needle} request; saw ${fetchUrls.join(", ")}`).toBeTruthy();
  return new URL(String(url), "https://careermonke.com").searchParams;
};

describe("the job function travels on every sort", () => {
  it("Most recent sends all three levels to /api/jobs/search", async () => {
    await getLiveJobs({
      page: 1,
      pageSize: 25,
      sortBy: "newest",
      jobFunctionCategory: "Product",
      jobFunctionSection: "Product Management",
      jobFunctionPill: "Product Manager, B2B/SaaS",
      candidate: null,
      preferences: null,
    });
    const params = paramsOf("/api/jobs/search");
    expect(params.get("jobFunctionCategory")).toBe("Product");
    expect(params.get("jobFunctionSection")).toBe("Product Management");
    // A comma inside a pill name survives the trip as one value.
    expect(params.get("jobFunctionPill")).toBe("Product Manager, B2B/SaaS");
  });

  it("a pick alone sends a reader with a profile to the server, never to the browser pool", async () => {
    await getLiveJobs({
      page: 1,
      pageSize: 25,
      sortBy: "match",
      jobFunctionCategory: "Product",
      candidate: { headline: "Software Engineer", skills: ["react", "typescript"], experience: [] } as any,
      preferences: null,
    });
    expect(preview.froms).toEqual([]);
    expect(paramsOf("/api/jobs/recommended").get("jobFunctionCategory")).toBe("Product");
  });

  it("no pick leaves both requests without the params", async () => {
    await getLiveJobs({ page: 1, pageSize: 25, sortBy: "newest", candidate: null, preferences: null });
    const params = paramsOf("/api/jobs/search");
    expect(params.has("jobFunctionCategory")).toBe(false);
    expect(params.has("jobFunctionSection")).toBe(false);
    expect(params.has("jobFunctionPill")).toBe(false);
  });
});
