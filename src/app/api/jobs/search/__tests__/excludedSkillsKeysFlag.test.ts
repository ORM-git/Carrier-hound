// Excluded skills on /api/jobs/search: the route filters the rows it already fetched, so the KEYS have their own
// variable (25 Dec 2026). Gating them on the RPC's flag made a shipped filter inert - the RPC exists in production, the
// route never calls it, and CM_EXCLUDED_SKILLS_RPC therefore said nothing about whether the filter could run.
//
// The 500s that put the old gate back (builds ef04af16 on 14 Dec and a0b9b090e628 on 15 Dec, any non-empty value) do
// not reproduce on this tree in any of these shapes. The variable is what lets production find out with the filter on
// and put it back in one step if a shape these cells do not cover turns up.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          const data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
          return Promise.resolve({ data, count: data.length, error: null }).then(res);
        };
        if (prop === "or") return (e: string) => (preds.push((r: any) => matchesPostgrestOr(e, r)), b);
        if (prop === "eq") return (c: string, v: any) => (preds.push((r: any) => r[c] === v), b);
        if (prop === "in") return (c: string, v: any[]) => (preds.push((r: any) => v.includes(r[c])), b);
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: state.users["tok-in"] || null }, error: null }) },
    from,
    rpc: async () => ({ data: null, error: { message: "no rpc in this fake" } }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown> = {}) => ({
  id, title: "Backend Engineer", company: "Acme", location: "Pune, India", category: "engineering",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "Java and Spring", skills: ["Java", "Spring"], top_keywords: [], company_id: "co_1",
  status: "active", is_active: true, salary_min: null, salary_max: null, currency: null, salary_period: null,
  salary_text: null, experience_years_min: null, experience_years_max: null,
  companies: { name: "Acme", logo_url: null }, ...o,
});

const JAVA = mk("00000000-0000-4000-8000-000000000901");
const GO = mk("00000000-0000-4000-8000-000000000902", { skills: ["Go"] });
const NULL_SKILLS = mk("00000000-0000-4000-8000-000000000903", { skills: null });
const EMPTY_SKILLS = mk("00000000-0000-4000-8000-000000000904", { skills: [] });
const NO_SKILLS_KEY = mk("00000000-0000-4000-8000-000000000905", { title: "Senior Backend Engineer" });
delete (NO_SKILLS_KEY as any).skills;

let search: (r: Request) => Promise<Response>;
const get = (qs: string) =>
  search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => String(j.id));

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

afterAll(() => { delete process.env.CM_EXCLUDED_SKILLS_KEYS; });

beforeEach(() => {
  delete process.env.CM_EXCLUDED_SKILLS_KEYS;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  const jobs = [JAVA, GO, NULL_SKILLS, EMPTY_SKILLS, NO_SKILLS_KEY];
  state.tables = {
    user_preferences: [{ user_id: "u_in", locations: [], eligibility_filter: false, salary_currency: null }],
    subscriptions: [], jobs, jobs_public: jobs,
  };
});

const EX = encodeURIComponent(JSON.stringify(["Java"]));

describe("excluded skills, with the filter's own variable", () => {
  // The default is ON (26 Dec 2026). It shipped OFF behind `v === "1"`, so production ran with the drawer's control
  // doing nothing while the variable a dashboard showed - CM_EXCLUDED_SKILLS_RPC - was read by no runtime code at all.
  // A behaviour that only happens if someone remembers to set a variable is a bug waiting to be reported, so the
  // unset case is now the working case and this cell pins it: nothing is set here.
  it("filters with the variable unset - the control works without anyone remembering a variable", async () => {
    expect(process.env.CM_EXCLUDED_SKILLS_KEYS).toBeUndefined();
    const res = await get(`pageSize=10&excludedSkills=${EX}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(ids(body), "the excluded skill is honoured by default").not.toContain(JAVA.id);
    expect(ids(body)).toEqual(expect.arrayContaining([GO.id]));
  });

  it("is inert only when the variable says so explicitly - and the param is still answered, never an error", async () => {
    process.env.CM_EXCLUDED_SKILLS_KEYS = "0";
    const body = await (await get(`pageSize=10&excludedSkills=${EX}`)).json();
    expect(ids(body), "an explicit off leaves the rows alone").toContain(JAVA.id);
  });

  it("hides a job that lists the skill, and keeps every row that states none", async () => {
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const res = await get(`pageSize=10&excludedSkills=${EX}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(ids(body)).not.toContain(JAVA.id);
    expect(ids(body)).toEqual(expect.arrayContaining([GO.id, NULL_SKILLS.id, EMPTY_SKILLS.id, NO_SKILLS_KEY.id]));
  }, 20000);

  it("holds across the shapes that used to answer 500", async () => {
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const shapes = [
      `pageSize=10&excludedSkills=${EX}`,
      `pageSize=10&search=backend&excludedSkills=${EX}`,
      `pageSize=10&search=${encodeURIComponent("senior backend engineer")}&excludedSkills=${EX}`,
      `pageSize=10&excludedSkills=${encodeURIComponent(JSON.stringify(["Java", "Python", "React"]))}`,
      `pageSize=10&sortBy=newest&excludedSkills=${EX}`,
      `pageSize=10&excludedSkills=${encodeURIComponent(JSON.stringify(["zzzznotaskill"]))}`,
    ];
    for (const qs of shapes) {
      const res = await get(qs);
      expect(res.status, qs).toBe(200);
      const body = await res.json();
      expect(Array.isArray(body.jobs), qs).toBe(true);
    }
  }, 30000);

  it("keeps a row whose skills cannot be read, with the filter on - the fail-open wrapper's own cell", async () => {
    // The cell that fails when the wrapper goes (reviewer, 25 Dec 2026): a getter that throws is the only shape that
    // reaches the `catch`, because `jobHasAnySkill` returns false on a non-array before touching anything. Switch on,
    // and the row still served with a 200 - 200 with the wrapper as shipped, 500 with it bypassed.
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const poisoned = mk("00000000-0000-4000-8000-000000000907", {});
    Object.defineProperty(poisoned, "skills", { get() { throw new Error("unreadable skills"); }, enumerable: true });
    state.tables = { ...state.tables, jobs: [poisoned, JAVA], jobs_public: [poisoned, JAVA] };
    const res = await get(`pageSize=10&excludedSkills=${EX}`);
    expect(res.status).toBe(200);
    expect(ids(await res.json())).toContain(poisoned.id);
  }, 20000);

  it("keeps a row whose skills are not an array at all", async () => {
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    const weird = mk("00000000-0000-4000-8000-000000000906", { skills: "Java, Spring" });
    state.tables = { ...state.tables, jobs: [weird], jobs_public: [weird] };
    const res = await get(`pageSize=10&excludedSkills=${EX}`);
    expect(res.status).toBe(200);
    expect(ids(await res.json())).toContain(weird.id);
  }, 20000);
});
