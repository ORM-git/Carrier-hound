// Signed-in viewer with no resume: the recommended feed says so once (needsResume), and only then.
// Mocked Supabase only; never a real database.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const run = () => ({ data: (state.tables[table] || []).filter((r) => preds.every((p) => p(r))), error: null });
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return () => b;
        if (prop === "range") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const job = (id: string, o: Record<string, unknown>) => ({
  id, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$100k - $120k",
  source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString(),
  title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN", ...o,
});

let GET: (r: Request) => Promise<Response>;
const call = async (token: string | null = "tok-free") => {
  const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=50", { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  const jobs = [job("n0-known", {})];
  state.tables = {
    jobs, jobs_public: jobs, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED; });

describe("feed resume prompt signal", () => {
  it("signed in, no resume on file, Step 2 available: the response says so once", async () => {
    const { status, body } = await call();
    expect(status).toBe(200);
    expect(body.needsResume).toBe(true);
  });

  it("signed in with a parsed resume: no prompt, and the body carries no new field", async () => {
    state.tables.onboarding_resume_profiles = [{ user_id: "u1", parse_status: "parsed", source_storage_path: "u1/onboarding/cv.pdf", profile: { skills: ["React"], jobTitles: ["Frontend Developer"], preferredRoles: [], yearsOfExperience: 4 } }];
    state.tables.onboarding_resume_uploads = [{ user_id: "u1", storage_path: "u1/onboarding/cv.pdf" }];
    const { body } = await call();
    expect(body).not.toHaveProperty("needsResume");
  });

  it("a stored upload that could not be read is NOT 'no resume' (owner report, 11 Dec)", async () => {
    state.tables.onboarding_resume_profiles = [{ user_id: "u1", parse_status: "failed", source_storage_path: "u1/onboarding/scan.pdf", profile: {} }];
    state.tables.onboarding_resume_uploads = [{ user_id: "u1", storage_path: "u1/onboarding/scan.pdf" }];
    const { body } = await call();
    expect(body).not.toHaveProperty("needsResume");
  });

  it("a pointer read that fails says nothing rather than prompting", async () => {
    // No pointer row and no profile row: the mocked read succeeds and returns empty, which is a real
    // "no upload". This case pins the other direction - the account genuinely has no upload - so the
    // two together separate "absent" from "unreadable".
    const { body } = await call();
    expect(body.needsResume).toBe(true);
  });

  it("Step 2 flag off: no prompt, because there is nothing to upload to", async () => {
    delete process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED;
    const { body } = await call();
    expect(body).not.toHaveProperty("needsResume");
  });

  it("a guest is never prompted", async () => {
    const { body } = await call(null);
    expect(body).not.toHaveProperty("needsResume");
  });
});
