// Main, 19 Dec 2026, live on 08d6c826: a reader with a saved floor of 800000 moved the Min Salary control to 12L. The
// chip read Rs12L+, and the request carried BOTH minSalary=800000 and salaryMin=1200000. The route reads minSalary
// first, so the feed answered the saved floor while the control showed the chosen one - a silently wrong filter.
//
// These pin the two halves that made that possible, and they assert on the URL the client actually builds rather than on
// the intent, the same way the cursor test does: a parameter dropped at the builder is invisible to any other assertion.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "../service";

describe("one salary floor per request, and it is the reader's own", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
      COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true",
      __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    });
    (globalThis as any).window = (globalThis as any).window || { location: { href: "http://localhost/jobs" } };
  });
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; vi.restoreAllMocks(); });

  const capture = async (args: any) => {
    const urls: string[] = [];
    global.fetch = vi.fn(async (input: any) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null }), {
        status: 200, headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    await getLiveJobs({ page: 1, pageSize: 25, sortBy: "match", ...args } as any);
    return urls.filter((u) => u.includes("/api/jobs/recommended"));
  };

  it("sends only the control's floor when the reader has moved it", async () => {
    const urls = await capture({
      salaryMin: "1200000",
      preferences: { minSalary: 800000, salaryCurrency: "INR" },
    });
    expect(urls.length).toBeGreaterThan(0);
    const url = new URL(urls[0], "http://localhost");
    expect(url.searchParams.get("salaryMin")).toBe("1200000");
    expect(url.searchParams.has("minSalary")).toBe(false);
  });

  it("falls back to the saved floor under its own name when the control names none", async () => {
    const urls = await capture({
      salaryMin: "",
      preferences: { minSalary: 800000, salaryCurrency: "INR" },
    });
    const url = new URL(urls[0], "http://localhost");
    expect(url.searchParams.get("minSalary")).toBe("800000");
    expect(url.searchParams.has("salaryMin")).toBe(false);
  });
});
