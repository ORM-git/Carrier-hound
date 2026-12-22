// The feed service accepted the job function pick and put it on neither request it builds. Asserted on the URL the
// client issues, because a parameter dropped at the builder is invisible to any other assertion.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "../service";

const PICK = { jobFunctionCategory: "Software/Internet/AI", jobFunctionSection: "Backend Engineering", jobFunctionPill: "C/C++ Engineer" };

describe("the job function pick is on the wire", () => {
  beforeAll(() => {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake" });
    (globalThis as any).window = (globalThis as any).window || { location: { href: "http://localhost/jobs" } };
  });
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  const firstUrl = async (args: Record<string, unknown>) => {
    const urls: string[] = [];
    global.fetch = vi.fn(async (input: any) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    await getLiveJobs({ page: 1, pageSize: 25, ...args } as any);
    return new URL(urls.find((u) => u.includes("/api/jobs/"))!, "http://localhost");
  };

  it.each([["match", "/api/jobs/recommended"], ["newest", "/api/jobs/search"]])("sort %s sends all three to %s", async (sortBy, path) => {
    const url = await firstUrl({ sortBy, ...PICK });
    expect(url.pathname).toBe(path);
    expect(Object.fromEntries(url.searchParams)).toMatchObject(PICK);
  });

  it("sends none of them when nothing was picked", async () => {
    const url = await firstUrl({ sortBy: "match", jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "" });
    expect([...url.searchParams.keys()].filter((k) => k.startsWith("jobFunction"))).toEqual([]);
  });
});
