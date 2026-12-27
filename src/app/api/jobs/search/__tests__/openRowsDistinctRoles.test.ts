import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Owner, 19 Dec (via main): five open ROWS do not guarantee five open CARDS. The page folds one card per role -
// employer group plus normalised title - so two of the server's five falling in the same role render as one card and
// the reader sees four. Measured live: five opened, four drawn, the dropped pair being Insightec "Clinical Application
// Specialist" twice. This pins the selection at the route: the five opened rows are five distinct roles.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.map(String).includes(String(r[c])) : r[c] === v))
      );
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push([c, v] as any), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: {
      getUser: async (token: string) => {
        const user = state.users[token];
        return user ? { data: { user }, error: null } : { data: { user: null }, error: { message: "invalid" } };
      },
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const job = (i: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`,
  title: `Engineer ${i}`,
  company: `Company ${i}`,
  company_id: `co-${i}`,
  location: "Bengaluru, India",
  category: "engineering",
  remote: false, remote_scope: "worldwide", country_code: "IN", job_type: "full-time", verified: true,
  posted_at: new Date(Date.now() - i * 60000).toISOString(), created_at: new Date(Date.now() - i * 60000).toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "INR", salary_period: "year",
  top_keywords: ["TypeScript"], status: "active", is_active: true,
  companies: { name: `Company ${i}`, logo_url: null },
  ...over,
});

const req = (url: string, token?: string) => new Request(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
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
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  // The top of the page holds a same-role pair (same employer, same title), then six distinct roles behind it.
  const rows = [
    job(1),
    // Same role as job(1) and the newest row on the page, so any recency order puts the pair inside the first five.
    job(2, { title: "Engineer 1", company: "Company 1", company_id: "co-1", posted_at: new Date(Date.now() + 60000).toISOString(), created_at: new Date(Date.now() + 60000).toISOString() }),
    job(3), job(4), job(5), job(6), job(7), job(8),
  ];
  state.tables = { jobs: rows, jobs_public: rows.map((r) => ({ ...r, company: "Verified Employer" })), subscriptions: [] };
});

describe("the open rows are five distinct roles", () => {
  it("opens five cards, not four, when the top of the page holds a same-role pair", async () => {
    const body = await (await search(req("http://localhost/api/jobs/search?page=1&pageSize=25", "tok-free"))).json();
    const open = (body.jobs as any[]).filter((j) => j.comp_masked === false);
    expect(open).toHaveLength(5);
    const roles = open.map((j) => `${j.company}\u0000${String(j.title).trim().toLowerCase()}`);
    expect(new Set(roles).size, "five open rows, five different roles").toBe(5);
    // The pair is not spent twice: the second row of the same role stays masked.
    const pair = (body.jobs as any[]).filter((j) => j.title === "Engineer 1");
    expect(pair.filter((j) => j.comp_masked === false)).toHaveLength(1);
  });
});
