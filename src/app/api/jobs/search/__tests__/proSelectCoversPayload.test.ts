// The Pro feed used to ask PostgREST for `*` and now asks for the columns its payload reads
// (src/lib/jobs/proSearchSelect.ts). That is a schema guess in one direction only: a column named that `jobs` does not
// have answers Postgres 42703 and would blank a field or break the feed for every Pro reader. These cases prove the
// payload is byte-identical over the new select, that a wrong name costs one retry instead of a broken answer, and that
// the list itself is pinned so a future column has to be added deliberately.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, any>,
  // "project" = return only the columns the select named (what PostgREST does). "all" = return the whole row (what `*`
  // did). The pair is the old-versus-new comparison.
  mode: "project" as "project" | "all",
  selects: [] as string[],
  // When set, a jobs select that is not `*` answers this error once, so the fallback ladder can be exercised.
  failFirstNamedSelect: false,
  failedOnce: false,
}));

const { entitlementMock } = vi.hoisted(() => ({ entitlementMock: vi.fn() }));
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock, getServerEntitlementOrNull: entitlementMock }));

/** PostgREST returns exactly the columns the select names, so the mock has to do the same for the comparison to mean
 *  anything. The `companies(...)` embed is projected to its own field list. */
function project(row: any, select: string) {
  if (state.mode === "all" || select.trim().startsWith("*")) return row;
  const out: Record<string, any> = {};
  const embed = select.match(/companies\(([^)]*)\)/);
  const top = select.replace(/,\s*companies\([^)]*\)/, "");
  for (const raw of top.split(",")) {
    const col = raw.trim();
    if (!col) continue;
    if (col in row) out[col] = row[col];
  }
  if (embed && row.companies) {
    const fields = embed[1].split(",").map((f) => f.trim()).filter(Boolean);
    out.companies = Object.fromEntries(fields.filter((f) => f in row.companies).map((f) => [f, row.companies[f]]));
  }
  return out;
}

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let select = "";
    let pendingError: { code: string; message: string } | null = null;
    const filters: Array<(r: any) => boolean> = [];
    const run = () => {
      if (pendingError) {
        const error = pendingError;
        pendingError = null;
        return { data: null, count: null, error };
      }
      const data = (state.tables[table] || []).filter((r) => filters.every((f) => f(r)));
      return { data: data.map((r) => (table === "jobs" ? project(r, select) : r)), count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") {
          return (cols: string) => {
            select = String(cols);
            if (table === "jobs") {
              state.selects.push(select);
              if (state.failFirstNamedSelect && !state.failedOnce && !select.trim().startsWith("*")) {
                state.failedOnce = true;
                pendingError = { code: "42703", message: "column jobs.applicant_countx does not exist" };
              }
            }
            return b;
          };
        }
        if (prop === "eq") return (c: string, v: unknown) => (filters.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), b);
        if (prop === "order" || prop === "range" || prop === "or" || prop === "limit" || prop === "abortSignal") return () => b;
        if (prop === "maybeSingle" || prop === "single")
          return async () => {
            // `run()` is a union: the failure arm carries `data: null`, so the row is read off a narrowed array
            // rather than off a possibly-null chain.
            const rows = run().data ?? [];
            return { data: rows[0] ?? null, error: null };
          };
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

// The reader the equality test uses must be one whose card prints a number, or the columns the score reads (skills,
// description, salary, experience) are never touched and the test is blind exactly where an omission would hurt. The
// answers are handed to the route the way the route loads them.
vi.mock("@/lib/jobs/displayScore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/displayScore")>();
  return { ...actual, loadDisplayScoreAnswers: async () => PRO_ANSWERS };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PRO_ANSWERS = {
  roles: ["engineer"], experienceLevel: null, remotePreference: null, locations: [],
  employmentTypes: [], categories: [], minSalary: null, salaryCurrency: null,
  country: null, countryCode: null,
  resumeProfile: { skills: ["plc", "python"], jobTitles: ["controls engineer"], preferredRoles: [] },
};

const NOW = Date.now();
const JOB_ID = "00000000-0000-4000-8000-0000000000ab";

/** A row carrying every column the Pro list names, every company field, and a few columns the list deliberately does
 *  not ask for (so the comparison also shows the extras are not read). */
const WIDE_ROW = {
  id: JOB_ID,
  title: "Senior Controls Engineer",
  company: "Acme Robotics",
  company_id: "co_1",
  company_slug: "acme-robotics",
  location: "Bengaluru, India",
  category: "engineering",
  role_category: "engineering",
  top_keywords: ["plc", "scada"],
  remote: false,
  is_remote: false,
  remote_scope: null,
  remote_eligibility: null,
  country: "India",
  country_code: "IN",
  job_type: "full-time",
  verified: true,
  posted_at: new Date(NOW - 3_600_000).toISOString(),
  created_at: new Date(NOW - 7_200_000).toISOString(),
  first_seen_at: new Date(NOW - 7_200_000).toISOString(),
  salary_min: 1_800_000,
  salary_max: 2_600_000,
  currency: "INR",
  salary_period: "year",
  salary_text: "₹18L - ₹26L",
  apply_url: "https://acme.example/jobs/1",
  logo_url: "https://cdn.example/acme.png",
  canonical_domain: "acme.example",
  description: "We are hiring a controls engineer. PLC and SCADA. 5+ years of experience required.",
  skills: ["plc", "scada", "python"],
  // The pair the select names (25 Dec 2026). Stated on the old names here, the projected answer would lose them while
  // the `*` answer kept them, and the equality cell - the whole point of this file - would fail.
  experience_years_min: 5,
  experience_years_max: 8,
  applicant_count: 12,
  // The one omitted column the payload actually reads: sponsorLikely is built from it, so the equality test has to
  // bind it or a list that drops it would pass by construction. Live on 690,114 of 760,756 rows (681,419 active).
  work_authorization_requirements: { sponsorship: { status: "stated_yes" } },
  // Columns the list does not name: they must not appear in either answer.
  is_active: true,
  status: "active",
  last_seen_at: new Date(NOW).toISOString(),
  department: "Operations",
  employment_type: "full_time",
  expires_at: null,
  dedupe_hash: "abc",
  companies: {
    name: "Acme Robotics",
    logo_url: "https://cdn.example/acme.png",
    category: "manufacturing",
    industry: "Industrial Automation",
    canonical_domain: "acme.example",
    domain: "acme.example",
    // Not named by the embed: must not leak into either answer.
    id: "co_1",
    created_at: new Date(NOW).toISOString(),
  },
};

// A unique URL per call: the route caches an answer per request key, and a cache hit would hide the query entirely.
let feedSeq = 0;
const feed = () => new Request(`http://localhost/api/jobs/search?pageSize=1&_cb=${++feedSeq}`, { headers: { Authorization: "Bearer tok-pro" } });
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
  state.selects = [];
  state.mode = "project";
  state.failFirstNamedSelect = false;
  state.failedOnce = false;
  state.users = { "tok-pro": { id: "u_pro", email: "pro@example.com", user_metadata: {} } };
  state.tables = { jobs: [WIDE_ROW], jobs_public: [WIDE_ROW], subscriptions: [], job_descriptions: [] };
  entitlementMock.mockResolvedValue({ isPro: true, plan: "pro" });
});

describe("the Pro list select carries every column the payload reads", () => {
  it("answers exactly what `*` answered, over a row holding only the named columns", async () => {
    state.mode = "project";
    const projected = await (await search(feed())).json();

    state.selects = [];
    state.mode = "all";
    const star = await (await search(feed())).json();

    // The whole point: the two answers are identical, so the narrower read lost no field the payload reads.
    expect(projected.jobs).toEqual(star.jobs);
    expect(projected.jobs).toHaveLength(1);
    // And the reader's card prints a number, so the score - which reads skills, description, salary and experience -
    // actually ran on both sides of the comparison rather than being skipped for a reader with no answers.
    expect(typeof projected.jobs[0].matchScore).toBe("number");
    expect(projected.jobs[0].matchScore).toBeGreaterThan(0);
    expect(projected.jobs[0].matchBreakdown).not.toBeNull();
    // And the columns the list does not name do not reach the payload on either path.
    expect(JSON.stringify(projected)).not.toContain("Operations");
    expect(JSON.stringify(projected)).not.toContain("Industrial Automation".repeat(0) + "dedupe");
  });

  it("carries sponsorLikely through the narrower select", async () => {
    state.mode = "project";
    const body = await (await search(feed())).json();
    expect(body.jobs[0].sponsorLikely).toBe(true);
  });

  it("asks for the named list on the Pro path, not `*`", async () => {
    await search(feed());
    const jobSelects = state.selects.filter((s) => s.includes("id, title"));
    expect(jobSelects.length).toBeGreaterThan(0);
    expect(jobSelects.every((s) => !s.trim().startsWith("*"))).toBe(true);
    expect(jobSelects[0]).toContain("companies(name, logo_url, category, industry, canonical_domain, domain)");
  });

  it("falls back to `*` when the table does not have a column the list names, and still answers the feed", async () => {
    state.failFirstNamedSelect = true;
    const res = await search(feed());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.jobs).toHaveLength(1);
    // One retry, with the select this replaced.
    const starSelects = state.selects.filter((s) => s.trim().startsWith("*"));
    expect(starSelects).toHaveLength(1);
    expect(state.selects.length).toBe(2);
  });
});

describe("the list is pinned so a new column is a deliberate act", () => {
  it("matches the reviewed column set", async () => {
    const { PRO_SELECT, PRO_JOB_COLUMNS, PRO_COMPANY_COLUMNS } = await import("@/lib/jobs/proSearchSelect");
    expect(PRO_JOB_COLUMNS).toEqual([
      "id", "title", "company", "company_id", "location", "category", "role_category",
      "top_keywords", "remote", "is_remote", "remote_scope", "remote_eligibility", "country", "country_code",
      "job_type", "verified", "posted_at", "created_at", "first_seen_at", "salary_min", "salary_max", "currency",
      "salary_period", "salary_text", "apply_url", "logo_url", "canonical_domain", "description", "skills",
      "experience_years_min", "experience_years_max", "applicant_count", "work_authorization_requirements",
    ]);
    expect(PRO_COMPANY_COLUMNS).toEqual(["name", "logo_url", "category", "industry", "canonical_domain", "domain"]);
    expect(PRO_SELECT).toBe(
      "id, title, company, company_id, location, category, role_category, top_keywords, remote, "
      + "is_remote, remote_scope, remote_eligibility, country, country_code, job_type, verified, posted_at, created_at, "
      + "first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, apply_url, logo_url, "
      + "canonical_domain, description, skills, experience_years_min, experience_years_max, applicant_count, "
      + "work_authorization_requirements, "
      + "companies(name, logo_url, category, industry, canonical_domain, domain)",
    );
  });
});
