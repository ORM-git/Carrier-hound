/**
 * /api/jobs/pro: one preference read per request, and the same body either way.
 *
 * The route used to read user_preferences three times for one Pro list (display answers, preferred skills,
 * salary currency). It now reads the row once, overlapping the jobs query. These tests pin both halves:
 *   1. exactly one user_preferences read;
 *   2. the folded read and the fallback (three separate reads) produce a byte-identical body for the same data,
 *      including every score, the currency and the skill list.
 *
 * Test-only: synthetic rows and a stub client, no network, no database.
 */
import { ZERO_MATCH_DISPLAY } from "@/lib/matcher/scoring";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, fromMock, entitlementMock, banMock, holder } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
  holder: { client: null as any },
}));

const PREF_ROW = {
  roles: ["Engineer"],
  experience_level: "senior",
  remote_preference: "hybrid",
  locations: ["Bengaluru, Karnataka, India"],
  employment_types: ["full-time"],
  categories: ["Software"],
  min_salary: 2000000,
  salary_currency: "inr",
  preferred_skills: ["typescript"],
};

const WISE_ID = "68b1ebff-d2bd-46af-9ef7-f923356e35ad";
const RESUME_PATH = "u1/onboarding/current.pdf";
const RESUME_PROFILE = { jobTitles: ["Senior Backend Engineer"], skills: ["TypeScript", "Node.js"], preferredRoles: ["Senior Backend Engineer"], education: [], yearsOfExperience: 5, location: "Bengaluru, India" };
const JOB = {
  id: "job-1",
  company_id: "co-1",
  title: "Senior Engineer",
  company: "Acme",
  location: "Bengaluru, Karnataka, India",
  salary_text: "20-30 LPA",
  salary_min: 2000000,
  salary_max: 3000000,
  currency: "INR",
  salary_period: "year",
  description: "Build things",
  // Three skills, not one: below SKILLS_EVIDENCE_MIN the list is not evidence of fit, and since 7.2 case 3 a posting that
  // names nothing measurable earns nothing on the skills part - this row is here to be an ordinary scoring row, not a
  // silent one.
  skills: ["typescript", "node.js", "react"],
  apply_url: "https://example.test/apply",
  remote: false,
  remote_scope: null,
  remote_eligibility: null,
  job_type: "full-time",
  category: "engineering",
  country: "India",
  country_code: "IN",
  posted_at: "2026-12-01T00:00:00.000Z",
  first_seen_at: "2026-12-01T00:00:00.000Z",
  status: "active",
  is_active: true,
  role_category: "engineering",
  top_keywords: ["typescript"],
  is_remote: false,
  logo_url: null,
  companies: { name: "Acme", logo_url: null, category: "MNC_BIGTECH", canonical_domain: "acme.test", domain: "acme.test" },
};

// Deliberately a row the scorer hard-excludes, so the computed-zero path is exercised by a real zero rather than by
// an off-role row: the pay ceiling sits under the reader's minimum salary.
const WISE = { ...JOB, id: WISE_ID, title: "FP&A Analyst (Finance Business Partnering)",
  company: "Wise", company_id: null, category: "finance", location: "Hyderabad, India", skills: [],
  description: "2-4+ years of relevant Finance Experience.", job_type: "full-time",
  salary_max: 500000, salary_min: 400000, currency: "INR", salary_period: "yearly" };

/** Stub PostgREST builder. `failFolded` rejects only the wide preference select, forcing the fallback path. */
function makeClient(opts: { failFolded?: boolean } = {}) {
  const prefSelects: string[] = [];
  const chainFor = (table: string, cols: string) => {
    const chain: any = {};
    let id: string | undefined;
    for (const m of ["eq", "or", "in", "order", "limit", "range", "neq", "is"])
      chain[m] = () => chain;
    chain.eq = (field: string, value: string) => { if (field === "id") id = value; return chain; };
    const run = () => {
      if (table === "user_preferences") {
        prefSelects.push(cols);
        // Fail only the folded select (roles AND preferred_skills). A real drift cannot do less: a column
        // that exists for one select exists for the other, so the fallback's own skills read must still work.
        if (opts.failFolded && cols.includes("roles") && cols.includes("preferred_skills")) {
          return { data: null, error: { code: "42703", message: "column user_preferences.preferred_skills does not exist" } };
        }
        return { data: PREF_ROW, error: null };
      }
      if (table === "jobs") return { data: id ? (id === WISE_ID ? WISE : JOB) : [JOB], error: null };
      // Owner, 14 Dec: the number is the parsed resume against the job, so this reader has one. Without it every
      // matchScore in this file would be null and the "same score on both read paths" claims would prove nothing.
      if (table === "onboarding_resume_profiles") {
        return { data: { parse_status: "parsed", source_storage_path: RESUME_PATH, profile: RESUME_PROFILE }, error: null };
      }
      if (table === "onboarding_resume_uploads") return { data: { storage_path: RESUME_PATH }, error: null };
      return { data: [], error: null };
    };
    chain.select = (c: string) => chainFor(table, c);
    chain.maybeSingle = async () => {
      const r = run();
      return { data: r.data, error: r.error };
    };
    chain.then = (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject);
    return chain;
  };
  const client = {
    from: (table: string) => {
      fromMock(table);
      return chainFor(table, "");
    },
  };
  return { client, prefSelects };
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: getUserMock }, from: (table: string) => { fromMock(table); return holder.client.from(table); } }),
}));
// The route reads the OrNull form since 28 Dec 2026 (a failed read is not a Free verdict), so the same mock answers
// both names: these cells are about the gate, not about which reader the route uses.
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock, getServerEntitlementOrNull: entitlementMock }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { GET } from "../route";

async function getWith(client: any) {
  holder.client = client;
  return GET(new Request("https://careermonke.test/api/jobs/pro?country_code=IN", { headers: { authorization: "Bearer t" } }));
}

describe("/api/jobs/pro preference reads", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    process.env.CM_PREFERRED_SKILLS_RANKING = "1";
    // Without this the preferred-skill list is empty on both paths, so skills would not be part of the
    // comparison at all: the byte-identical claim would be true but weaker than it says.
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
    getUserMock.mockReset();
    fromMock.mockReset();
    entitlementMock.mockReset();
    banMock.mockReset();
    getUserMock.mockResolvedValue({ data: { user: { id: "u1", user_metadata: {} } }, error: null });
    banMock.mockResolvedValue({ isBlocked: false });
    entitlementMock.mockResolvedValue({ isPro: true });
  });

  it("reads user_preferences once and returns the list", async () => {
    const { client, prefSelects } = makeClient();
    const res = await getWith(client);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.isPro).toBe(true);
    expect(body.jobs).toHaveLength(1);
    expect(prefSelects).toHaveLength(1);
    expect(prefSelects[0]).toContain("preferred_skills");
    expect(prefSelects[0]).toContain("salary_currency");
  });

  it("returns a byte-identical body when the single read fails and the three old reads run", async () => {
    const folded = makeClient();
    const foldedRes = await getWith(folded.client);
    const foldedBody = await foldedRes.json();

    const fallback = makeClient({ failFolded: true });
    const fallbackRes = await getWith(fallback.client);
    const fallbackBody = await fallbackRes.json();

    // The fallback really did read three times: folded select, display select, skills select, currency select.
    expect(fallback.prefSelects.length).toBeGreaterThan(1);
    // referenceInstant is a wall clock taken per response, so it differs between two requests by design; every other
    // field must still be byte-identical, and both instants must be real times.
    const stripInstant = (b: any) => { const { referenceInstant: _referenceInstant, ...rest } = b; return rest; };
    expect(JSON.stringify(stripInstant(fallbackBody))).toBe(JSON.stringify(stripInstant(foldedBody)));
    expect(Date.parse(foldedBody.referenceInstant)).toBeGreaterThan(0);
    expect(Date.parse(fallbackBody.referenceInstant)).toBeGreaterThan(0);
    expect(foldedBody.jobs[0].salary_display).toContain("₹");
    expect(foldedBody.jobs[0].matchScore).toBe(fallbackBody.jobs[0].matchScore);
  });

  // Owner, 14 Dec: "every card carries a score ... No card may render without a number." A computed 0 is a score, so
  // this route stops turning it into a null. The old mapping (null + matchScoreSuppressed) made the browser-pool path
  // the last surface where a card rendered the "Not scored yet" placeholder for a row that had been scored, and it put
  // the card and the detail at odds over the same job. This test fails on that mapping.
  it("a zero raw score prints the zero floor with its basis, and only a row with no score at all stays null", async () => {
    holder.client = makeClient().client;
    const read = async (id: string) => {
      const res = await GET(new Request(`https://careermonke.test/api/jobs/pro?id=${id}`, { headers: { authorization: "Bearer t" } }));
      expect(res.status).toBe(200);
      return (await res.json()).job;
    };
    // Owner, 14 Dec: a row the salary rule excludes has no parts to measure, so its raw score is 0 - and since the
    // same day's "zero to nhi rakhna he 30 40 hi dedo" it prints the zero floor rather than 0. The basis now reads
    // "computed" because a displayed zero no longer exists to be named. Only a reader with no resume has no number.
    expect(await read(WISE_ID)).toMatchObject({ id: WISE_ID, matchScore: ZERO_MATCH_DISPLAY, scoreBasis: "computed" });
    expect((await read(WISE_ID)).matchScoreSuppressed).toBeUndefined();
    const strict = await read(JOB.id);
    expect(strict.matchScore).toBeGreaterThan(50);
    expect(strict.scoreBasis).toBe("computed");
    expect(strict.matchBreakdown).not.toBeNull();
    expect(strict.matchScoreSuppressed).toBeUndefined();
  });

  it("the saved skill list is still read once, and it no longer moves the number", async () => {
    // Owner, 14 Dec: saved preferred skills are out of the score (the four resume parts are the whole number), so this
    // pins the new rule rather than the old one: the read still happens, the number does not follow it.
    const withSkills = makeClient();
    const withSkillsBody = await (await getWith(withSkills.client)).json();

    PREF_ROW.preferred_skills = ["cobol"];
    const withoutMatch = makeClient();
    const withoutMatchBody = await (await getWith(withoutMatch.client)).json();
    PREF_ROW.preferred_skills = ["typescript"];

    expect(withSkills.prefSelects).toHaveLength(1);
    expect(withSkillsBody.jobs[0].matchScore).not.toBeNull();
    expect(withSkillsBody.jobs[0].matchScore).toBe(withoutMatchBody.jobs[0].matchScore);
  });
});
