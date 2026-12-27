// A cookie-only request is still the reader's own session (owner report, 22 Dec 2026).
//
// The symptom was two symptoms at once on one comped Pro account, /jobs?category=engineering: every card read "NOT
// SCORED YET" AND company, location and salary were blurred as if the reader were Free. One cause explains both - the
// route resolved identity from the Authorization bearer alone, so a browser request carrying only the session cookie
// was answered as a guest, and a guest has no plan and no resume. The blur is the stronger witness: a paying reader was
// being shown a Free view, and the number was missing for the same reason.
//
// These cells pin the four things that must be true of the cookie path on this route: it identifies the reader (plan
// AND resume), it does not widen the guest payload, a cookie that reads no session stays a guest, and a bearer request
// is unaffected.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cookieUser: { id: "u-pro" } as { id: string } | null,
  isPro: true,
  cookieReads: 0,
  /** Every token the route asked the auth server to verify, in order. */
  verifiedTokens: [] as string[],
  resumeReads: 0,
  /** "ok" answers every read; "missTwice" models the bug's trigger (the budgeted read and its retry both missing);
   * "never" is a read that never answers at all. */
  resumePlan: "ok" as "ok" | "missTwice" | "missAll",
}));

const RESUME_PROFILE = {
  skills: ["React", "TypeScript", "JavaScript"],
  yearsOfExperience: 4,
  jobTitles: ["Senior Frontend Engineer"],
  preferredRoles: ["Frontend Engineer"],
  seniority: "senior",
};

const ROW = {
  id: "j1",
  title: "Senior Frontend Engineer",
  company: "Zensar",
  company_id: "co_1",
  category: "engineering",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  location: "Bengaluru, India",
  country_code: "IN",
  country: "IN",
  salary_min: 1200000,
  salary_max: 1800000,
  currency: "INR",
  salary_period: "year",
  salary_text: "\u20b912-18 LPA",
  source_type: "direct",
  source: "direct",
  status: "active",
  is_active: true,
  posted_at: "2026-12-20T00:00:00.000Z",
  created_at: "2026-12-20T00:00:00.000Z",
  skills: ["React", "TypeScript", "JavaScript"],
  description: "React TypeScript frontend. 4+ years of experience.",
};

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any) => Promise.resolve({ data: [ROW], count: 1, error: null }).then(res);
        }
        if (prop === "maybeSingle" || prop === "single") {
          return async () => ({
            // The reader's saved preferences. Present so the answers builder has a row to build from, which is what a
            // real signed-in reader has; the resume comes from the mocked loader below.
            data: {
              roles: ["Frontend Engineer"], experience_level: "senior", remote_preference: null,
              locations: ["Bengaluru, India"], employment_types: [], categories: [], min_salary: null,
              salary_currency: "INR", eligibility_filter: true, preferred_skills: [],
            },
            error: null,
          });
        }
        return () => b;
      },
    });
    return b;
  }
  const client = {
    // The auth server verifies whatever token it is given; here the one inside the session cookie is the valid one, and
    // any other token (a bearer) is not. This is the same call the bearer path makes, which is the point of the fix.
    auth: { getUser: async (token: string) => {
      state.verifiedTokens.push(token);
      return { data: { user: token === SESSION_TOKEN ? { id: "u-pro" } : null }, error: null };
    } },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

// The session the browser holds, read through the same server client the app uses.
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    state.cookieReads += 1;
    return { auth: { getUser: async () => ({ data: { user: state.cookieUser } }) } };
  },
}));

const ent = () => ({
  isPro: state.isPro,
  status: state.isPro ? "active" : "none",
  planName: state.isPro ? "Pro" : "Free Tier",
  inGracePeriod: false,
});
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: async () => ent(),
  getServerEntitlementOrNull: async () => ent(),
}));

// The resume the number is computed from. Without it every card is legitimately unscored, which is the state the bug
// produced for the wrong reason - so this fixture must carry one, or the score assertion would pass on the bug.
vi.mock("@/lib/onboarding/resumeParse", () => ({
  loadResumeProfileForRanking: async () => {
    state.resumeReads += 1;
    const call = state.resumeReads;
    if (state.resumePlan === "ok") return RESUME_PROFILE;
    // A read that misses its budget does not answer at all: that is what makes the route's sentinel fire, and the
    // sentinel is what marks the answer "unread". A null here would be a read that answered "no resume", which is a
    // different case and must not be modelled as the bug.
    if (call <= 2) return new Promise(() => {});
    return state.resumePlan === "missTwice" ? RESUME_PROFILE : null;
  },
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const SESSION_TOKEN = "access-token-for-u-pro";
const SESSION_JSON = JSON.stringify({ access_token: SESSION_TOKEN, refresh_token: "r", expires_in: 3600, user: { id: "u-pro" } });
/** base64url, the shape @supabase/ssr writes after its `base64-` prefix. */
const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const SESSION_COOKIE_VALUE = "base64-" + b64url(SESSION_JSON);
/** One cookie carrying the whole session. */
const COOKIE = `sb-abc-auth-token=${SESSION_COOKIE_VALUE}`;
/** The shape a real browser sends when the encoded session is larger than one cookie: two chunks, split mid-value. */
const CHUNKED_COOKIE = (() => {
  const mid = Math.floor(SESSION_COOKIE_VALUE.length / 2);
  return `sb-abc-auth-token.0=${SESSION_COOKIE_VALUE.slice(0, mid)}; sb-abc-auth-token.1=${SESSION_COOKIE_VALUE.slice(mid)}`;
})();
let feed: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // Step 2 is what gates the resume read at all (strict "true"), and the number needs the resume.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  });
  feed = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  state.cookieUser = { id: "u-pro" };
  state.isPro = true;
  state.cookieReads = 0;
  state.verifiedTokens = [];
  state.resumeReads = 0;
  state.resumePlan = "ok";
});

const withCookie = (headers: Record<string, string> = {}) =>
  new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", { headers: { cookie: COOKIE, ...headers } });
const asGuest = () => new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering");

describe("a request identified by its session cookie", () => {
  it("is not answered as a guest: the plan and the resume are both read", async () => {
    const res = await feed(withCookie());
    const body = await res.json();
    expect(res.status).toBe(200);
    // The plan: this is the blur. A Pro reader must never be served the masked shape.
    expect(body.isPro).toBe(true);
    expect(res.headers.get("x-cm-viewer")).not.toBe("guest");
    // The number: the resume read is what the score needs, and the bug lost both together.
    expect(state.resumeReads).toBeGreaterThan(0);
    const scored = body.jobs.filter((job: any) => typeof job.matchScore === "number");
    expect(scored.length, "rows carrying a computed number").toBeGreaterThan(0);
    expect(body.jobs.every((job: any) => job.scoreBasis !== "not-computed")).toBe(true);
    // The reader was actually read from the cookie's token, through the same call the bearer path makes.
    expect(state.verifiedTokens).toContain(SESSION_TOKEN);
    // And not through a second Supabase client, which is the path that resolved nothing on the live build.
    expect(state.cookieReads).toBe(0);
  });

  it("a guest with no cookie still gets the guest shape", async () => {
    const res = await feed(asGuest());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(false);
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
    expect(state.cookieReads).toBe(0);
    expect(state.resumeReads).toBe(0);
  });

  it("a chunked session cookie is the same session (the shape a real browser sends)", async () => {
    // The live failure this fix exists for: the encoded session is larger than one cookie, so the browser carries it
    // as `.0` and `.1`. A reader that only looks for the unchunked name sees no session at all - which is what a
    // hand-made small cookie in a test hid.
    const res = await feed(new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", { headers: { cookie: CHUNKED_COOKIE } }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(true);
    expect(body.jobs.every((job: any) => job.scoreBasis !== "not-computed")).toBe(true);
  });

  it("a chunk set with a hole in it is no session, not half of one", async () => {
    const mid = Math.floor(SESSION_COOKIE_VALUE.length / 2);
    const holed = `sb-abc-auth-token.0=${SESSION_COOKIE_VALUE.slice(0, mid)}; sb-abc-auth-token.2=${SESSION_COOKIE_VALUE.slice(mid)}`;
    const res = await feed(new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", { headers: { cookie: holed } }));
    const body = await res.json();
    expect(body.isPro).toBe(false);
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
  });

  it("a cookie carrying a token the auth server rejects leaves the request a guest", async () => {
    // A stale or revoked session is a guest, exactly as before: the cookie says a session may be present, the auth
    // server decides whether it is.
    const stale = `sb-abc-auth-token=base64-${b64url(JSON.stringify({ access_token: "revoked-token" }))}`;
    const res = await feed(new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", { headers: { cookie: stale } }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.isPro).toBe(false);
    expect(res.headers.get("x-cm-viewer")).toBe("guest");
  });

  it("a resume read that misses twice still gets the page scored", async () => {
    // The trigger behind the report: the prepool read and its budgeted retry both miss, which used to strip the number
    // off every card. The third attempt is started only on a miss and collected after the pool, so the page still
    // carries its numbers. Three reads, not two: the healthy path is untouched, and this cell proves the recovery ran.
    state.resumePlan = "missTwice";
    const res = await feed(withCookie());
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(state.resumeReads).toBeGreaterThanOrEqual(3);
    const scored = body.jobs.filter((job: any) => typeof job.matchScore === "number");
    expect(scored.length, "rows carrying a computed number after the recovery read").toBeGreaterThan(0);
  });

  it("a page that could not be scored at all is logged as an error", async () => {
    // The other half of the report: a page with no numbers on it used to be indistinguishable from a healthy one in
    // the logs. It must now say so, with the read that missed named.
    state.resumePlan = "missAll";
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: any[]) => { errors.push(args.map(String).join(" ")); });
    const warn = vi.spyOn(console, "warn").mockImplementation((...args: any[]) => { errors.push(args.map(String).join(" ")); });
    try {
      const res = await feed(withCookie());
      const body = await res.json();
      expect(res.status).toBe(200);
      expect(body.jobs.every((job: any) => job.scoreBasis === "not-computed")).toBe(true);
      const line = errors.find((text) => text.includes("Signed-in page served with no scores"));
      expect(line, "the error line naming the unscored page").toBeTruthy();
      // The line has to name what was missing, or an operator cannot tell this from a reader with no resume.
      expect(line).toContain('"resume":"unread"');
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  });

  it("a bearer request is unchanged: it is resolved from the token, not the cookie", async () => {
    const res = await feed(
      new Request("https://x.test/api/jobs/recommended?pageSize=5&category=engineering", {
        headers: { authorization: "Bearer some-token", cookie: COOKIE },
      })
    );
    expect(res.status).toBe(200);
    // The bearer path never reaches for the cookie, whatever the request also carries.
    expect(state.cookieReads).toBe(0);
  });
});
