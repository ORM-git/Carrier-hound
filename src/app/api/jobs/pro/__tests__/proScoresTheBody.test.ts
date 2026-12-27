/**
 * One job, one reader, one number - whichever route scores it.
 *
 * `/api/jobs/search` resolves the posting body out of `job_descriptions` before it scores (search/route.ts:527,
 * :2746). `/api/jobs/pro` loaded the same map at :320 and then scored the RAW row at :330, applying the resolved body
 * only to the object it returned at :335. So on a row whose `jobs.description` is empty - which is almost every row:
 * 40,504 active rows against 766,418 in the table, measured 24 Dec - Pro scored a job on no text at all and printed a
 * different number for it than the list did.
 *
 * This cell is the observable equality, not a structural check: both routes are called for the same job and the same
 * reader, and the two `matchScore` values must be equal. On the code before the fix the Pro number is the no-body
 * number, so the cell fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  // #3659: a table can be made to error, always or once, and every read is counted, so a cell can tell a failed read
  // from an empty one and can see the retry happen.
  errors: {} as Record<string, any>,
  errorOnce: new Set<string>(),
  reads: {} as Record<string, number>,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      state.reads[table] = (state.reads[table] ?? 0) + 1;
      if (state.errors[table]) return { data: null, count: 0, error: state.errors[table] };
      if (state.errorOnce.has(table)) {
        state.errorOnce.delete(table);
        return { data: null, count: 0, error: { message: "connection reset" } };
      }
      const data = (state.tables[table] || []).filter((r) =>
        filters.every(([c, v]) => (Array.isArray(v) ? v.includes(r[c]) : r[c] === v)));
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => Promise.resolve(run()).then(res);
        if (prop === "select" || prop === "or" || prop === "order" || prop === "limit" || prop === "range") return () => b;
        if (prop === "eq" || prop === "in" || prop === "is" || prop === "gte" || prop === "lte" || prop === "ilike") {
          return (c: string, v: unknown) => (prop === "eq" || prop === "in" ? filters.push([c, v]) : undefined, b);
        }
        if (prop === "maybeSingle" || prop === "single") {
          // The error travels with the row (#3659): a table made to fail must reach the caller as a failed read, not as
          // a clean empty answer, or a cell about read failures would be testing the mock's error handling instead.
          return async () => {
            const r = run();
            return { data: (r.data ?? [])[0] ?? null, error: r.error };
          };
        }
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
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ({ isPro: true, status: "active" }),
  getServerEntitlementOrNull: async () => ({ isPro: true, status: "active" }),
}));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));

const JOB_ID = "77777777-7777-4777-8777-777777777777";
const TOKEN = "tok-reader";

// The body that lives in job_descriptions and names skills the title does not: this is the text the score is made of.
const BODY =
  "Backend platform role. You will run Kubernetes and Terraform, write Go and PostgreSQL, and own the CI pipelines " +
  "that ship them. Experience with gRPC and distributed tracing is expected. The team is 12 engineers across two " +
  "timezones and the on-call rotation is one week in six.";

const ROW = {
  id: JOB_ID,
  company_id: "co_1",
  title: "Platform Engineer",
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
  posted_at: "2026-12-01T00:00:00.000Z",
  created_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z",
  salary_min: 1200000,
  salary_max: 1500000,
  currency: "INR",
  salary_period: "year",
  salary_text: "INR 12L",
  top_keywords: [],
  status: "active",
  is_active: true,
  // The column the scorer was reading: empty, exactly as it is on 95% of active rows.
  description: "",
  skills: [],
  apply_url: "https://acme.invalid/apply",
  companies: { name: "Acme", logo_url: null, domain: "acme.invalid" },
};

const PREFS = {
  user_id: "u_reader",
  roles: ["engineer"],
  locations: [],
  employment_types: [],
  categories: [],
  experience_level: "senior",
  remote_preference: "any",
  min_salary: null,
  salary_currency: null,
  country_code: "IN",
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    // The score is the resume against the job, so the reader needs one: the Step 2 flag and a confirmed candidate
    // profile are what make loadDisplayScoreAnswers answer with resume signals.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
}, 60000);

beforeEach(() => {
  state.errors = {};
  state.errorOnce = new Set<string>();
  state.reads = {};
  state.users = { [TOKEN]: { id: "u_reader", email: "reader@example.com", user_metadata: {} } };
  state.tables = {
    jobs: [{ ...ROW }],
    jobs_public: [{ ...ROW }],
    // The body, in the table, where almost every row keeps it.
    job_descriptions: [{ job_id: JOB_ID, description_text: BODY }],
    user_preferences: [{ ...PREFS }],
    subscriptions: [{ user_id: "u_reader", status: "active", plan: "monthly" }],
    candidate_profiles: [{
      user_id: "u_reader",
      skills: ["Go", "Kubernetes", "Terraform", "PostgreSQL", "gRPC"],
      headline: "Platform engineer",
      location: "Bengaluru, India",
      experience_json: null,
      education_json: null,
      confirmed_at: "2026-12-01T00:00:00.000Z",
    }],
  };
});

const proScore = async () => {
  // A fresh module graph per call: both routes share library modules, and a cache warmed by one route would make the
  // other's number depend on call order rather than on the row.
  vi.resetModules();
  const proPost = (await import("@/app/api/jobs/pro/route")).POST;
  const res = await proPost(
    new Request("https://careermonke.test/api/jobs/pro", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ ids: [JOB_ID] }),
    }),
  );
  const body = await res.json();
  return body?.jobs?.[0]?.matchScore ?? null;
};

const proJob = async () => {
  vi.resetModules();
  const proPost = (await import("@/app/api/jobs/pro/route")).POST;
  const res = await proPost(
    new Request("https://careermonke.test/api/jobs/pro", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ ids: [JOB_ID] }),
    }),
  );
  const body = await res.json();
  return body?.jobs?.[0] ?? null;
};

const searchScore = async () => {
  vi.resetModules();
  const searchGet = (await import("@/app/api/jobs/search/route")).GET;
  const res = await searchGet(
    new Request("http://localhost/api/jobs/search?pageSize=2", { headers: { Authorization: `Bearer ${TOKEN}` } }),
  );
  const body = await res.json();
  return body?.jobs?.[0]?.matchScore ?? null;
};

describe("the same job scored through /jobs and through /api/jobs/pro", () => {
  // Pro is measured FIRST in every cell, on a fresh module graph. The two routes share library modules, so a call
  // order that let one warm the other would make this cell pass on a route that scores nothing at all - which is the
  // shape of the bug, not a detail of the harness.
  // 30s: this cell drives both routes end to end and the two-route path measured ~5.1s here, over vitest's 5s default.
  it("prints the same number, because both score the body the reader sees", { timeout: 30000 }, async () => {
    const fromPro = await proScore();
    const fromSearch = await searchScore();
    expect(fromPro).not.toBeNull();
    expect(fromSearch).not.toBeNull();
    expect(fromPro).toBe(fromSearch);
  });

  it("agrees with the list on a row with no body too, so the agreement is not an accident of one row", async () => {
    state.tables.job_descriptions = [];
    const fromPro = await proScore();
    const fromSearch = await searchScore();
    expect(fromPro).not.toBeNull();
    expect(fromPro).toBe(fromSearch);
  });

  it("and the body is doing the work: the number differs between the two rows", async () => {
    // Guards the direction a do-nothing route would also pass: if neither route read the body, both cells above would
    // still agree. The two numbers have to be different for the agreement to mean anything.
    const withBody = await proScore();
    state.tables.job_descriptions = [];
    const withoutBody = await proScore();
    expect(withBody).not.toBe(withoutBody);
  });
});

// Score issue, 25 Dec 2026 (owner: "card aur detail pe same number"). The detail opens through GET ?id=, and that branch
// was left out of the 24 Dec fix: it resolved the body for the returned object and scored the raw row. The two branches
// returned different numbers and different revisions for the same job, so the detail dropped the card's number and
// reconcileFeedWithDetail then overwrote the card with the detail's.
const proDetail = async () => {
  vi.resetModules();
  const proGet = (await import("@/app/api/jobs/pro/route")).GET;
  const res = await proGet(
    new Request(`https://careermonke.test/api/jobs/pro?id=${JOB_ID}`, { headers: { authorization: `Bearer ${TOKEN}` } }),
  );
  return (await res.json())?.job ?? null;
};
const proListRow = async () => {
  vi.resetModules();
  const proPost = (await import("@/app/api/jobs/pro/route")).POST;
  const res = await proPost(
    new Request("https://careermonke.test/api/jobs/pro", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ ids: [JOB_ID] }),
    }),
  );
  return (await res.json())?.jobs?.[0] ?? null;
};

describe("the detail read (GET ?id=) scores the same body as the list", () => {
  it("prints the list's number, under the list's revision, with the list's parts", { timeout: 30000 }, async () => {
    const detail = await proDetail();
    const listed = await proListRow();
    expect(detail?.matchScore).not.toBeNull();
    expect(detail.matchScore).toBe(listed.matchScore);
    // The revision covers the body, so equal revisions are what lets the page keep the card's number on the detail.
    expect(detail.scoreRevision).toBe(listed.scoreRevision);
    expect(detail.matchBreakdown?.shares).toBeTruthy();
  });
});

describe("#3659: a failed resume read is not a reader with no resume", () => {
  it("says read-failed rather than not-computed, and tries the read twice", { timeout: 30000 }, async () => {
    state.errors.onboarding_resume_profiles = { message: "connection reset" };
    state.errors.candidate_profiles = { message: "connection reset" };
    const job = await proJob();
    expect(job.matchScore).toBeNull();
    expect(job.scoreBasis).toBe("read-failed");
    // The retry is the feed's second chance: two attempts at the onboarding door before the answer is given up on.
    expect(state.reads.onboarding_resume_profiles).toBeGreaterThanOrEqual(2);
  });

  it("a read that fails once and answers on the retry still scores the row", { timeout: 30000 }, async () => {
    state.errorOnce.add("candidate_profiles");
    const job = await proJob();
    expect(job.matchScore).not.toBeNull();
    expect(job.scoreBasis).toBe("computed");
  });
});

// #3629, the shape the reader sees: a resume read that misses once gives a number on the card and null on the detail,
// because the feed retries and the detail did not. Same reader, same row, same run.
describe("#3629: the detail prints the number the card prints when the resume read misses once", () => {
  it("matches the list's number after a single failed resume read", { timeout: 30000 }, async () => {
    state.errorOnce.add("candidate_profiles");
    const detail = await proDetail();
    const listed = await proListRow();
    expect(detail?.matchScore).not.toBeNull();
    expect(detail.matchScore).toBe(listed.matchScore);
    expect(detail.scoreBasis).toBe("computed");
  });
});

// The harness itself, held to its contract. The first version of the #3659 cells passed because `maybeSingle` dropped
// the error and indexed a null row - a crash inside the mock, not the route's behaviour. A mock that turns a failing
// table into a clean empty answer makes every cell above it measure nothing, so the property is asserted here.
describe("the harness hands back the error with the row", () => {
  it("a table made to fail answers an error, not an empty success", async () => {
    state.errors.candidate_profiles = { message: "connection reset" };
    const { createClient } = await import("@supabase/supabase-js");
    const answer = await (createClient("https://fake.supabase.co", "anon-fake") as any)
      .from("candidate_profiles").select("confirmed_at").eq("user_id", "u_reader").maybeSingle();
    expect(answer.error).toMatchObject({ message: "connection reset" });
    expect(answer.data).toBeNull();
  });
});
