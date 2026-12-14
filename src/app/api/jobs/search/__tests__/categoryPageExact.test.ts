import { beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

// A category chip returned rows from other categories. Live, page 1, limit 25, each row checked against its own
// category field: healthcare 20 of 25, legal 18, operations 17, customer-support 22 wrong. The cause was the title
// fallback (`category = <slug> OR title matches a term`), and the chip counts never included those rows, so the chip
// and the page disagreed by design. The filter is now the category itself. These pin that, and pin the cost.

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) => filters.every((f) => f(r)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => ({ data: { user: state.users[t] ?? null }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, category: string, title: string) => ({
  id, title, company: "Acme", location: "Bengaluru, India", category, remote: false, remote_scope: null,
  remote_eligibility: null, country_code: "IN", job_type: "full-time", verified: true,
  posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(), apply_url: "",
  description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  companies: { name: "Acme", logo_url: null },
});

const req = (url: string) => new Request(url, { headers: { Authorization: "Bearer tok-in" } });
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

beforeEach(() => {
  // This file pins the STRICT contract: a category page is that category. The relaxation ladder (owner, 13 Dec)
  // widens a page that came up short, so it is off here; its own behaviour is pinned in searchLadder.test.ts.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [],
  };
});

describe("a category page is that category, never a mixture", () => {
  it("a row of another category is not returned for the chip, even when its title matches the chip's words", async () => {
    const nurse = mk("00000000-0000-4000-8000-000000000001", "healthcare", "Staff Nurse");
    // Stored as design, titled with the word "Health": this is the row that used to pad the healthcare page.
    const impostor = mk("00000000-0000-4000-8000-000000000002", "design", "Health Policy Design Lead");
    state.tables.jobs = [nurse, impostor];
    state.tables.jobs_public = [nurse, impostor];

    const body = await (await search(req("http://localhost/api/jobs/search?category=healthcare&page=1&pageSize=10&sortBy=newest"))).json();
    const ids = (body.jobs || []).map((j: any) => j.id);
    expect(ids).toEqual([nurse.id]);
    expect((body.jobs || []).every((j: any) => j.category === "healthcare")).toBe(true);
  });

  it("the documented cost: a row whose title says Nurse but whose stored category is other is not in the chip", async () => {
    // This is the price of exact pages, written down rather than discovered. The category backfill is what moves
    // these rows into their real category; when it lands, this test changes with it.
    const untagged = mk("00000000-0000-4000-8000-000000000003", "other", "Registered Nurse");
    state.tables.jobs = [untagged];
    state.tables.jobs_public = [untagged];

    const body = await (await search(req("http://localhost/api/jobs/search?category=healthcare&page=1&pageSize=10&sortBy=newest"))).json();
    expect(body.jobs).toEqual([]);
  });

  it("a row stored in the chip is still found by its own category, with no title needed", async () => {
    const quiet = mk("00000000-0000-4000-8000-000000000004", "healthcare", "Reception");
    state.tables.jobs = [quiet];
    state.tables.jobs_public = [quiet];

    const body = await (await search(req("http://localhost/api/jobs/search?category=healthcare&page=1&pageSize=10&sortBy=newest"))).json();
    expect((body.jobs || []).map((j: any) => j.id)).toEqual([quiet.id]);
  });
});
