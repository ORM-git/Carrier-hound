import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";

// A keyword search must not ask for an exact count: its OR of unindexed substring branches
// scans every row and hits the 15s statement timeout. Filters without a keyword stay exact.

const seen = vi.hoisted(() => ({ countModes: [] as Array<string | undefined> }));

const AUTH = { Authorization: "Bearer tok-in" };

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "select") return (_c: string, opts?: { count?: string }) => (seen.countModes.push(opts?.count), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => { seen.countModes = []; });

// FEED_NO_COUNT (on by default since #1627) removes the count request entirely, so this suite pins it off to keep
// testing the count mode it exists for, and the default no-count shape is asserted beside it below.
describe("search count mode (FEED_NO_COUNT pinned off)", () => {
  beforeEach(() => __setFeedNoCountForTests(false));
  afterEach(() => __setFeedNoCountForTests(null));
  it("keyword search requests an estimated count, never exact", async () => {
    await search(new Request("https://x.test/api/jobs/search?q=engineer", { headers: AUTH }));
    expect(seen.countModes).toContain("estimated");
    expect(seen.countModes).not.toContain("exact");
  });
  it("a filter without a keyword still requests an exact count", async () => {
    await search(new Request("https://x.test/api/jobs/search?category=engineering", { headers: AUTH }));
    expect(seen.countModes).toContain("exact");
  });
});

describe("no-count mode (the default)", () => {
  beforeEach(() => { __setFeedNoCountForTests(true); seen.countModes = []; });
  afterEach(() => __setFeedNoCountForTests(null));

  it("neither a keyword search nor a plain filter requests any count", async () => {
    const keyword = await (await search(new Request("https://x.test/api/jobs/search?q=engineer", { headers: AUTH }))).json();
    const filter = await (await search(new Request("https://x.test/api/jobs/search?category=engineering", { headers: AUTH }))).json();
    expect(seen.countModes.length).toBeGreaterThan(0);
    expect(seen.countModes.every((m) => m === undefined)).toBe(true);
    expect(keyword.totalCount).toBeNull();
    expect(filter.totalCount).toBeNull();
  });
});
