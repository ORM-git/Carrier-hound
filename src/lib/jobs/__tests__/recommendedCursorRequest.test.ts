import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "../service";

/**
 * Owner, 14 Dec, from the live capture on 5a19dcf5: the browser made nine feed requests and not one carried a cursor,
 * while the server was returning nextCursor on every page and honouring it correctly. The page was paging by number
 * into a list the server rebuilds per request, so it stalled at 131 cards.
 *
 * The cursor is dropped when the request is BUILT, not when it is read: the recommended branch of getLiveJobs builds
 * its own URLSearchParams (page, pageSize and every filter) and never sets `cursor`. Asserting on the URL the client
 * actually builds is the only assertion that catches that.
 */
describe("the recommended request carries the cursor it was given", () => {
  beforeAll(() => {
    Object.assign(process.env, {
      NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
      COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true",
      __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    });
  });
  const realFetch = global.fetch;
  beforeAll(() => { (globalThis as any).window = (globalThis as any).window || { location: { href: "http://localhost/jobs" } }; });
  afterEach(() => { global.fetch = realFetch; vi.restoreAllMocks(); });

  const capture = async (cursor: string | null) => {
    const urls: string[] = [];
    global.fetch = vi.fn(async (input: any) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ jobs: [], totalCount: null, hasNextPage: true, nextCursor: "t1|2026-12-13T00:00:00.000Z|aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await getLiveJobs({ page: 2, pageSize: 25, sortBy: "match", cursor } as any);
    return urls;
  };

  it("sets cursor= when the page hands one back, and omits it on the first page", async () => {
    const cursor = "t1|2026-12-13T00:00:00.000Z|aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const withCursor = await capture(cursor);
    const recommended = withCursor.filter((u) => u.includes("/api/jobs/recommended"));
    expect(recommended.length).toBeGreaterThan(0);
    expect(recommended.some((u) => u.includes(`cursor=${encodeURIComponent(cursor)}`))).toBe(true);

    const firstPage = await capture(null);
    const firstRecommended = firstPage.filter((u) => u.includes("/api/jobs/recommended"));
    expect(firstRecommended.every((u) => !u.includes("cursor="))).toBe(true);
  });
});
