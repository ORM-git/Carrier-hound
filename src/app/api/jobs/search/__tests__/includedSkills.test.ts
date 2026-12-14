import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Include skills is the mirror of Exclude, and it has one behaviour that is easy to get wrong: a job that lists no
// skills cannot match an include. The control says so, and this suite pins it, so nobody can turn "unknown" into
// "show it" or "hide it" silently later.
//
// It also pins the param contract: a malformed list is a 400 (a broken saved filter never becomes an unfiltered
// feed), an absent param is no filter, and with the owner flag off the param is ignored rather than failing.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v));
      const total = data.length;
      if (rng) data = data.slice(rng[0], rng[1] + 1);
      else if (lim !== null) data = data.slice(0, lim);
      return { data, count: total, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
          if (prop === "limit") return (n: number) => ((lim = n), b);
          if (prop === "range") return (a: number, z: number) => ((rng = [a, z]), b);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
          return () => b;
        },
      }
    );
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

const NOW = Date.now();
const mk = (i: number, skills: string[] | null) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  title: `Backend Engineer ${i}`,
  company: "Acme",
  location: "Bengaluru, India",
  category: "engineering",
  remote: false,
  remote_scope: null,
  remote_eligibility: null,
  country_code: "IN",
  country: "India",
  job_type: "full-time",
  verified: true,
  posted_at: new Date(NOW - i * 1000).toISOString(),
  created_at: new Date(NOW - i * 1000).toISOString(),
  apply_url: "",
  description: "",
  skills,
  top_keywords: [],
  company_id: "co_1",
  status: "active",
  is_active: true,
  companies: { name: "Acme", logo_url: null },
});

const req = (extra: string) => new Request(`https://cm.test/api/jobs/search?pageSize=25&eligibility=off${extra}`, { headers: { Authorization: "Bearer tok-in" } });
const include = (skills: string[]) => `&includedSkills=${encodeURIComponent(JSON.stringify(skills))}`;
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    CM_EXCLUDED_SKILLS_RPC: "1",
    CM_INCLUDED_SKILLS: "1",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // 30 rows: every third lists Java, every fifth lists Rust, row 2 lists no skills at all.
  const rows = Array.from({ length: 30 }, (_, k) => {
    const i = k + 1;
    if (i === 2) return mk(i, null);
    const skills = [i % 3 === 0 ? "Java" : "Python"];
    if (i % 5 === 0) skills.push("Rust");
    return mk(i, skills);
  });
  state.tables = { jobs: rows, jobs_public: rows };
});

describe("include skills", () => {
  it("keeps only rows that list at least one included skill, and leaves out rows with no skill data", async () => {
    const res = await search(req(include(["Rust"])));
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids: string[] = body.jobs.map((j: any) => j.id);
    const expected = state.tables.jobs.filter((r) => Array.isArray(r.skills) && r.skills.includes("Rust")).map((r) => r.id);
    expect(ids).toEqual(expected);
    // Row 2 has no skills: it cannot match an include, so it is not in the answer.
    expect(ids).not.toContain(state.tables.jobs[1].id);
  });

  it("is case-insensitive through the same skill key the exclude uses", async () => {
    const body = await (await search(req(include(["rust"])))).json();
    expect(body.jobs.length).toBeGreaterThan(0);
  });

  it("include and exclude together: include narrows, exclude removes from the narrowed set", async () => {
    const body = await (
      await search(req(`${include(["Python", "Java"])}&excludedSkills=${encodeURIComponent(JSON.stringify(["Java"]))}`))
    ).json();
    const ids: string[] = body.jobs.map((j: any) => j.id);
    const javaIds = new Set(state.tables.jobs.filter((r) => Array.isArray(r.skills) && r.skills.includes("Java")).map((r) => r.id));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.some((id) => javaIds.has(id))).toBe(false);
  });

  it("a malformed list is a 400, never an unfiltered feed", async () => {
    const bad = await search(req(`&includedSkills=${encodeURIComponent(JSON.stringify("Rust"))}`));
    expect(bad.status).toBe(400);
    const junk = await search(req(`&includedSkills=not-json`));
    expect(junk.status).toBe(400);
  });

  it("flag off: the param is ignored (no 400, no narrowing)", async () => {
    delete process.env.CM_INCLUDED_SKILLS;
    const body = await (await search(req(include(["Rust"])))).json();
    expect(body.jobs.length).toBe(25);
    process.env.CM_INCLUDED_SKILLS = "1";
  });
});
