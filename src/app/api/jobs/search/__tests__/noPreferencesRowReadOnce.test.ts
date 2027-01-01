// A reader with no saved preferences is read once per request, not twice (1 Jan 2027).
//
// The route reads the preferences row and the resume, and hands both to the answers builder so the builder reads nothing.
// It handed them over only when there WAS a row. With none, the builder asked for the same row and the same resume again,
// after the first reads had finished, on every request: that second pass was all of `precache` beyond `preauth` and
// `preent`. These cells hold the saving, and the three cases where the second read is still the right answer.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";

const READER = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  reads: [] as string[],
  // How many more reads of a table answer an error.
  errors: {} as Record<string, number>,
  tables: {} as Record<string, any[]>,
}));
const cache = vi.hoisted(() => ({ map: new Map<string, string>() }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) =>
          Promise.resolve({ data: state.tables[table] ?? [], count: (state.tables[table] ?? []).length, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return () => {
          state.reads.push(table);
          if ((state.errors[table] ?? 0) > 0) {
            state.errors[table] -= 1;
            return Promise.resolve({ data: null, error: { message: "read failed" } });
          }
          return Promise.resolve({ data: state.tables[table]?.[0] ?? null, error: null });
        };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: READER } }, error: null }) },
    from,
    rpc: async () => ({ data: null, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/cache/redis", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cache/redis")>();
  const adapter = {
    isEnabled: () => true,
    get: async (k: string) => cache.map.get(k) ?? null,
    set: async (k: string, v: string) => { cache.map.set(k, v); return true; },
    del: async (k: string) => cache.map.delete(k),
    incr: async () => 1,
    runScript: async () => null,
  };
  return { ...actual, getRedis: () => adapter };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const JOB = {
  id: "66666666-6666-4666-8666-666666666666", title: "Senior React Engineer", company: "Acme Corp", location: "Bengaluru, India",
  category: "engineering", remote: false, country_code: "IN", country: "India", job_type: "full-time", verified: true,
  posted_at: "2026-12-01T00:00:00.000Z", created_at: "2026-12-01T00:00:00.000Z", first_seen_at: "2026-12-01T00:00:00.000Z",
  top_keywords: [], company_id: "co_1", status: "active", is_active: true, skills: ["React", "TypeScript"],
  companies: { name: "Acme Corp", logo_url: null, domain: "acme.invalid" },
};
const PREFS = {
  locations: [], eligibility_filter: true, salary_currency: "INR", country_code: "IN", roles: ["react engineer"],
  experience_level: "senior", remote_preference: "any", employment_types: ["full-time"], categories: ["engineering"], min_salary: null,
};
const RESUME = {
  parse_status: "parsed", source_storage_path: "p/1", onboarding_resume_uploads: { storage_path: "p/1" },
  profile: { jobTitles: ["React Engineer"], skills: ["React", "TypeScript"], yearsOfExperience: 6, education: [], location: null, preferredRoles: [] },
};

let search: (r: Request) => Promise<Response>;
let resetEmbed: () => void;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
  resetEmbed = (await import("@/lib/onboarding/resumeParse"))._resetPointerEmbedUnsupportedForTests;
}, 60000);

beforeEach(() => {
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  state.reads = [];
  state.errors = {};
  state.tables = {
    jobs: [{ ...JOB }], jobs_public: [{ ...JOB }],
    subscriptions: [{ status: "active", plan_id: "monthly" }],
    user_preferences: [], onboarding_resume_profiles: [RESUME], candidate_profiles: [],
    onboarding_resume_uploads: [{ storage_path: "p/1" }],
  };
  cache.map.clear();
  resetEmbed();
});
afterEach(() => { delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED; });

const call = async () => {
  const res = await search(new Request("http://localhost/api/jobs/search?pageSize=2", { headers: { Authorization: "Bearer tok" } }));
  expect(res.status).toBe(200);
  return { body: await res.json() };
};
const readsOf = (table: string) => state.reads.filter((t) => t === table).length;

describe("a signed-in reader with no preferences row", () => {
  it("is read once: one preferences read, one read of each resume door", async () => {
    const { body } = await call();
    expect(body.jobs[0].matchScore).toEqual(expect.any(Number));
    expect(readsOf("user_preferences")).toBe(1);
    expect(readsOf("onboarding_resume_profiles")).toBe(1);
    expect(readsOf("candidate_profiles")).toBe(1);
  });

  it("gets the same answer as the builder's own second read gives", async () => {
    const once = await call();
    state.reads = [];
    // The cached empty row still sends the builder to the table, which is the path every request took before.
    const twice = await call();
    expect(readsOf("user_preferences")).toBe(1);
    expect(once.body).toEqual(twice.body);
  });

  it("with no resume either is still read once, and has no score", async () => {
    state.tables.onboarding_resume_profiles = [];
    const { body } = await call();
    expect(body.jobs[0].matchScore).toBeNull();
    expect(readsOf("user_preferences")).toBe(1);
    expect(readsOf("candidate_profiles")).toBe(1);
  });
});

describe("the second read stays where it is the right answer", () => {
  it("preferences saved while the empty row is cached are used on the next request", async () => {
    await call();
    state.tables.user_preferences = [{ ...PREFS }];
    cache.map.forEach((_v, k) => { if (!k.startsWith("cm:prepool:")) cache.map.delete(k); });
    state.reads = [];
    const after = await call();
    expect(readsOf("user_preferences")).toBe(1);
    cache.map.clear();
    const fresh = await call();
    expect(after.body.jobs[0].matchScore).toBe(fresh.body.jobs[0].matchScore);
    expect(after.body.jobs[0].scoreRevision).toBe(fresh.body.jobs[0].scoreRevision);
  });

  it("a resume read that failed is not taken for a reader with no resume", async () => {
    // The embedded read and the plain one behind it both fail once; the builder's own read then finds the resume.
    state.errors = { onboarding_resume_profiles: 2 };
    const { body } = await call();
    expect(body.jobs[0].matchScore).toEqual(expect.any(Number));
  });

  it("a preferences read that answered an error is not taken for a reader with none", async () => {
    state.tables.user_preferences = [{ ...PREFS }];
    state.errors = { user_preferences: 1 };
    const failedOnce = await call();
    expect(readsOf("user_preferences")).toBe(2);
    state.errors = {};
    cache.map.clear();
    const clean = await call();
    expect(failedOnce.body.jobs[0].matchScore).toBe(clean.body.jobs[0].matchScore);
  });
});
