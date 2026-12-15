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

  // Owner, 15 Dec, via main: the server issues the cursor and the browser treats it as opaque - it passes the exact token
  // back and never mints, edits or verifies one on this path. A rung cursor is `t1|at|id|rung|signature`, so the token has
  // characters (`|`, `_`, `-`) that a careless URL build could mangle; the signature only verifies if every byte survives.
  const SERVER_TOKEN = "t1|2026-12-13T00:00:00.000Z|aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee|job_type|Y30hCRXX7eXKAWAQ2AxKUg";

  it("returns the server's token untouched and sends the exact same bytes on the next request", async () => {
    const urls: string[] = [];
    global.fetch = vi.fn(async (input: any) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ jobs: [], totalCount: null, hasNextPage: true, nextCursor: SERVER_TOKEN }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const first: any = await getLiveJobs({ page: 1, pageSize: 25, sortBy: "match" } as any);
    expect(first.nextCursor).toBe(SERVER_TOKEN);
    await getLiveJobs({ page: 2, pageSize: 25, sortBy: "match", cursor: first.nextCursor } as any);
    const sent = urls.filter((u) => u.includes("/api/jobs/recommended")).pop()!;
    expect(new URL(sent, "http://localhost").searchParams.get("cursor")).toBe(SERVER_TOKEN);
  });

  // Owner, 15 Dec, via main: the local resume cursor (tailCursor) is the browser-side walk of its own tail query, and it
  // never reaches /api/jobs/recommended. The route's verification signs every cursor it accepts, so a local cursor that
  // leaked onto this request would be answered as the strict first page - a silent reset of the reader's feed. This pins
  // that the request carries the server's token and nothing else.
  it("never sends the local tail cursor to the recommended route", async () => {
    const LOCAL_TAIL = "t1|2026-12-12T00:00:00.000Z|bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    const urls: string[] = [];
    global.fetch = vi.fn(async (input: any) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ jobs: [], totalCount: null, hasNextPage: true, nextCursor: SERVER_TOKEN }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    await getLiveJobs({ page: 2, pageSize: 25, sortBy: "match", cursor: SERVER_TOKEN, tailCursor: LOCAL_TAIL } as any);
    const recommended = urls.filter((u) => u.includes("/api/jobs/recommended"));
    expect(recommended.length).toBeGreaterThan(0);
    for (const u of recommended) {
      const params = new URL(u, "http://localhost").searchParams;
      expect(params.has("tailCursor")).toBe(false);
      expect(params.get("cursor")).toBe(SERVER_TOKEN);
      expect(u).not.toContain(encodeURIComponent(LOCAL_TAIL));
      expect(u).not.toContain(LOCAL_TAIL);
    }
  });

  it("never invents a cursor: when the server hands none back, the result has none and the page decides (retry or end)", async () => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: null, hasNextPage: true }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const res: any = await getLiveJobs({ page: 1, pageSize: 25, sortBy: "match" } as any);
    expect(res.nextCursor).toBeNull();
    // Nothing was synthesized from rows or from the page number on this path.
    expect(res.tailCursor).toBeUndefined();
  });
});
