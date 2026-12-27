// Main, 19 Dec 2026: the salary floor is compared in USD-yearly, and the route converts it into each row's own
// currency and period (SALARY_MIN_NORMALIZED_ENABLED is on in production). The conversion needs the currency the
// reader's control is denominated in. The recommended request never carried it: the page handed `salaryCurrency` to
// the service and the recommended builder sent `salaryMin` alone, so the route fell back to the saved onboarding
// answer and then to USD. An INR reader's Rs 8L was read as $800,000, which sets an INR-row threshold in the crores
// and excludes every Indian row that states a salary - the market that matters most.
//
// These assert on the URL the client actually builds, the same way the cursor and one-parameter tests do: a value
// dropped at the builder is invisible to every assertion downstream of it.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "../service";

describe("the salary floor travels with the currency the reader chose", () => {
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

  it("sends the control's currency beside the floor", async () => {
    const urls = await capture({ salaryMin: "800000", salaryCurrency: "INR" });
    expect(urls.length).toBeGreaterThan(0);
    const url = new URL(urls[0], "http://localhost");
    expect(url.searchParams.get("salaryMin")).toBe("800000");
    expect(url.searchParams.get("salaryMinCurrency")).toBe("INR");
  });

  it("sends no currency when the control names none, so the route keeps its own fallback", async () => {
    const urls = await capture({ salaryMin: "800000", salaryCurrency: null });
    const url = new URL(urls[0], "http://localhost");
    expect(url.searchParams.get("salaryMin")).toBe("800000");
    expect(url.searchParams.has("salaryMinCurrency")).toBe(false);
  });
});
