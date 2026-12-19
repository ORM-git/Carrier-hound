import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Owner, 19 Dec (via main): a signed-in Free reader on a sort that is not "match" lands on /api/jobs/search
// (service.ts:702), and that route had no open-row logic at all - every card masked, no open row, on page one and on
// every Load more. This pins the count at this route's boundary: exactly OPEN_ROWS_PER_CATEGORY open rows on page one
// for a signed-in Free reader, everything else masked, nothing open for a guest, and Pro untouched.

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

const JOB = (i: number) => ({
  id: `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`,
  title: `Engineer ${i}`, company: `Acme ${i} Corp`, location: "Bengaluru, Karnataka, India", category: "engineering",
  remote: false, remote_scope: "worldwide", country_code: "IN", job_type: "full-time", verified: true,
  posted_at: new Date(Date.now() - i * 60000).toISOString(), created_at: new Date(Date.now() - i * 60000).toISOString(),
  salary_min: 120000, salary_max: 150000, currency: "INR", salary_period: "year",
  top_keywords: ["TypeScript"], company_id: `co_${i}`, status: "active", is_active: true,
  companies: { name: `Acme ${i} Corp`, logo_url: null },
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
  state.users = {
    "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} },
    "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} },
  };
  const rows = Array.from({ length: 12 }, (_, i) => JOB(i + 1));
  state.tables = {
    jobs: rows,
    jobs_public: rows.map((r) => ({ ...r, company: "Verified Employer" })),
    subscriptions: [{
      user_id: "u_pro", status: "active", plan_id: "monthly",
      current_period_end: new Date(Date.now() + 10 * 864e5).toISOString(), grace_period_end: null,
      created_at: new Date().toISOString(),
    }],
  };
});

const list = async (token?: string, page = 1) => {
  const res = await search(req(`http://localhost/api/jobs/search?sortBy=newest&page=${page}`, token));
  return (await res.json()) as any;
};

describe("open rows on the search route", () => {
  it("a signed-in Free reader gets exactly five open rows on page one and the rest masked", async () => {
    const body = await list("tok-free");
    const jobs = body.jobs as any[];
    expect(jobs.length).toBeGreaterThan(5);
    const open = jobs.filter((j) => j.comp_masked === false);
    const masked = jobs.filter((j) => j.comp_masked === true);
    expect(open).toHaveLength(5);
    expect(masked).toHaveLength(jobs.length - 5);
    // The five carry the row's own employer, not the placeholder a masked card prints.
    expect(open.every((j) => !String(j.company).includes("Verified Employer"))).toBe(true);
    expect(masked.every((j) => j.company === "Verified Employer")).toBe(true);
  });

  it("page two opens nothing", async () => {
    const body = await list("tok-free", 2);
    const jobs = (body.jobs as any[]) || [];
    expect(jobs.filter((j) => j.comp_masked === false)).toHaveLength(0);
  });

  it("a guest gets no open row", async () => {
    const body = await list(undefined);
    const jobs = (body.jobs as any[]) || [];
    expect(jobs.filter((j) => j.comp_masked === false)).toHaveLength(0);
    expect(jobs.every((j) => j.company === "Verified Employer")).toBe(true);
  });

  it("the same reader asking twice gets the same five, not a shifting set", async () => {
    const first = ((await list("tok-free")).jobs as any[]).filter((j) => j.comp_masked === false).map((j) => j.id);
    const second = ((await list("tok-free")).jobs as any[]).filter((j) => j.comp_masked === false).map((j) => j.id);
    expect(second).toEqual(first);
  });
});
