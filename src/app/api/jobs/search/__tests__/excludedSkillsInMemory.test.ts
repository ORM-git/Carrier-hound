import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// Owner report 13 Dec: on /api/jobs/search, excluding any skill emptied the feed. Measured live on an onboarded
// Free account: no exclusion answered 8 jobs in 4.9 s; excludedSkills=["zzzznotaskill"], a set that matches
// nothing, answered 1 job in 11.5 s. The route swapped its base relation for the jobs_without_excluded_skills
// RPC, PostgREST could not push the ordered LIMIT into it (3.6-4.4 s for 25 rows), and the windowed page loop
// starved and served a partial page.
//
// The exclusion now runs in memory over the rows the route already fetched, like the recommended route. This
// suite pins the two properties that make that a fix and not a claim:
//   1. an exclusion that matches nothing returns the SAME ids and the SAME nextCursor as no exclusion;
//   2. an exclusion that matches removes exactly those rows and keeps the rest, in order.
// It also pins that the RPC is never called: a later change that puts the slow read back goes red here.

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
  rpcCalls: [] as string[],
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
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "range") return (a: number, z: number) => ((rng = [a, z]), b);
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
    rpc: async (name: string) => {
      state.rpcCalls.push(name);
      return { data: { allowed: true, retry_after: 0, current_count: 1 }, error: null };
    },
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (i: number, skills: string[]) => ({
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

const url = (extra: string) => `https://cm.test/api/jobs/search?pageSize=25&eligibility=off${extra}`;
const req = (extra: string) => new Request(url(extra), { headers: { Authorization: "Bearer tok-in" } });
const exclusion = (skills: string[]) => `&excludedSkills=${encodeURIComponent(JSON.stringify(skills))}`;
let search: (r: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    CM_EXCLUDED_SKILLS_RPC: "1",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  state.rpcCalls = [];
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  // 40 newest rows; every third one lists Java, one lists C++ (a regex metacharacter), the rest list Python.
  const rows = Array.from({ length: 40 }, (_, k) => {
    const i = k + 1;
    if (i === 4) return mk(i, ["C++", "SQL"]);
    return mk(i, i % 3 === 0 ? ["Java", "Spring Boot"] : ["Python", "SQL"]);
  });
  state.tables = { jobs: rows, jobs_public: rows };
});

const body = async (r: Request) => {
  const res = await search(r);
  expect(res.status).toBe(200);
  return res.json();
};

describe("/api/jobs/search with saved skill exclusions", () => {
  it("an exclusion that matches nothing returns the same ids and the same nextCursor as no exclusion", async () => {
    const base = await body(req(""));
    const none = await body(req(exclusion(["zzzznotaskill"])));
    expect(none.jobs.map((j: any) => j.id)).toEqual(base.jobs.map((j: any) => j.id));
    expect(none.nextCursor).toBe(base.nextCursor);
    expect(none.hasNextPage).toBe(base.hasNextPage);
    expect(base.jobs.length).toBe(25);
  });

  it("an exclusion that matches removes exactly those rows and keeps the rest in order", async () => {
    // No base request here on purpose: this case builds its expectation from the fixture rather than from a second
    // response, so an unused `base` was the lint ratchet's one new warning in the first version of this patch.
    const noJava = await body(req(exclusion(["Java"])));
    const javaIds = new Set(state.tables.jobs.filter((r) => r.skills.includes("Java")).map((r) => r.id));
    // The page is the same ordered stream minus the excluded rows, refilled to a full page from further down.
    const expected = state.tables.jobs.map((r) => r.id).filter((id: string) => !javaIds.has(id)).slice(0, 25);
    const got = noJava.jobs.map((j: any) => j.id);
    expect(got).toEqual(expected);
    expect(got.some((id: string) => javaIds.has(id))).toBe(false);
    // The page is refilled from further down the same ordered set, so it is still a full page.
    expect(noJava.jobs.length).toBe(25);
    expect(noJava.nextCursor).not.toBeNull();
  });

  it("a regex metacharacter skill excludes its own rows and nothing else", async () => {
    const base = await body(req(""));
    const noCpp = await body(req(exclusion(["C++"])));
    const ids = noCpp.jobs.map((j: any) => j.id);
    expect(ids).not.toContain(base.jobs[3].id);
    expect(ids).toContain(base.jobs[0].id);
  });

  it("never reads the excluded-skills RPC: the page comes from the table", async () => {
    await body(req(exclusion(["Java"])));
    expect(state.rpcCalls).not.toContain("jobs_without_excluded_skills");
  });
});

// Owner, 14 Dec: with CM_EXCLUDED_SKILLS_RPC off in production the 500 stopped and the filter silently stopped with
// it, because the keys were gated on that flag. The flag decides whether the database RPC may run; the in-memory
// filter does not need it. Measured live: excluding ["Python"] returned the same 25 ids as no exclusion, three of
// them carrying Python.
describe("exclusions apply in memory with the RPC flag off", () => {
  it("still removes the rows carrying the excluded skill, and leaves the rest in order", async () => {
    const previous = process.env.CM_EXCLUDED_SKILLS_RPC;
    delete process.env.CM_EXCLUDED_SKILLS_RPC;
    try {
      const plain = await body(req(""));
      const excluded = await body(req(exclusion(["Java"])));
      const excludedIds: string[] = excluded.jobs.map((j: any) => j.id);
      // Every row that carries the excluded skill is gone from the answer...
      for (const row of excluded.jobs) {
        expect((row.skills || []).map((s: string) => s.toLowerCase())).not.toContain("java");
      }
      // ...the page is still full (the read over-fetches to refill), and what is left keeps the plain order: the
      // excluded ids are a subsequence of the plain ids with the Java rows taken out.
      const plainIds: string[] = plain.jobs.map((j: any) => j.id);
      // The plain answer does not select `skills` (nothing needs it without an exclusion), so the corpus is the
      // authority on which ids carry Java.
      const javaIds = new Set<string>((state.tables.jobs || []).filter((r: any) => (r.skills || []).includes("Java")).map((r: any) => String(r.id)));
      expect(javaIds.size).toBeGreaterThan(0);
      // The answer actually changed, and no row carrying Java survived. Without the filter running the ids would be
      // identical - the silent state this pins.
      expect(excludedIds).not.toEqual(plainIds);
      expect(excludedIds.filter((id) => javaIds.has(id))).toEqual([]);
      // The page is still full (the read over-fetches to refill), and the rows kept from the unfiltered page keep their order.
      expect(excludedIds.length).toBe(plainIds.length);
      const sharedExcluded = excludedIds.filter((id) => plainIds.includes(id));
      const sharedPlain = plainIds.filter((id) => excludedIds.includes(id));
      expect(sharedExcluded).toEqual(sharedPlain);
      expect(sharedExcluded.length).toBeLessThan(plainIds.length);
      expect(state.rpcCalls).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env.CM_EXCLUDED_SKILLS_RPC;
      else process.env.CM_EXCLUDED_SKILLS_RPC = previous;
    }
  });

  it("returns ids identical to no exclusion when the skill matches nothing", async () => {
    const previous = process.env.CM_EXCLUDED_SKILLS_RPC;
    delete process.env.CM_EXCLUDED_SKILLS_RPC;
    try {
      const plain = await body(req(""));
      const excluded = await body(req(exclusion(["zzzznotaskill"])));
      expect(excluded.jobs.map((j: any) => j.id)).toEqual(plain.jobs.map((j: any) => j.id));
      expect(excluded.nextCursor).toBe(plain.nextCursor);
    } finally {
      if (previous === undefined) delete process.env.CM_EXCLUDED_SKILLS_RPC;
      else process.env.CM_EXCLUDED_SKILLS_RPC = previous;
    }
  });
});
