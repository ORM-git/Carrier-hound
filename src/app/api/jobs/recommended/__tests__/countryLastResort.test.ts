// The country-only last resort was refused before it started: its 900ms allowance is under the default 1,500ms floor, so
// the reader got a 503. Other cells hid it with a smaller budget. Every cell here runs at the default budget. Mocked
// Supabase only: the pool reads fail at once, and no job in India fits the contract pick, so only this read can answer.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ jobs: [] as any[], lateMs: 0, countryReads: 0 }));

vi.mock("@supabase/supabase-js", () => {
  const read = (table: string) => {
    const keep: Array<(r: any) => boolean> = [];
    let window: [number, number] | null = null;
    let byCountry = false;
    const answer = () => {
      if (!table.startsWith("jobs")) return { data: table === "subscriptions" ? [PRO] : [], error: null };
      if (window && window[1] - window[0] > 100) return { data: null, error: { message: "injected pool failure" } };
      if (byCountry) state.countryReads += 1;
      const rows = state.jobs.filter((r) => keep.every((k) => k(r))).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
      return { data: window ? rows.slice(window[0], window[1] + 1) : rows, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (ok: any, no: any) => Promise.resolve(answer()).then(ok, no);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: answer().data?.[0] ?? null, error: null });
        if (p === "eq") return (c: string, v: unknown) => (keep.push((r) => r[c] === v), b);
        if (p === "in") return (c: string, v: unknown[]) => ((byCountry = byCountry || c === "country_code"), keep.push((r) => v.includes(r[c])), b);
        if (p === "or") return (e: string) => (keep.push((r) => matchesPostgrestOr(e, r)), b);
        if (p === "gte") return (c: string, v: any) => (keep.push((r) => r[c] >= v), b);
        if (p === "range") return (f: number, t: number) => {
          window = [f, t];
          if (byCountry && t < 100) lateClock();
          return b;
        };
        return () => b;
      },
    });
    return b;
  };
  return { createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.invalid" } }, error: null }) },
    from: read,
    rpc: () => read("jobs"),
  }) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PRO = { user_id: "u1", status: "active", plan_id: "monthly", current_period_end: new Date(Date.now() + 9e8).toISOString(), grace_period_end: null, created_at: new Date().toISOString() };

const realNow = Date.now.bind(Date);
/** The read takes its deadline from the first clock call after its query is built. The clock is late from the second. */
const lateClock = () => {
  let calls = 0;
  if (state.lateMs > 0) vi.spyOn(Date, "now").mockImplementation(() => realNow() + (calls++ > 0 ? state.lateMs : 0));
};

const hour = 3600e3;
const job = (id: string, age: number, o: Record<string, unknown>) => ({
  id, title: "Frontend Developer", company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: true, remote_scope: "remote",
  source_type: "ats", source: "ats", status: "active", is_active: true, posted_at: new Date(realNow() - age * hour).toISOString(), created_at: new Date(realNow() - age * hour).toISOString(), ...o,
});
const IN_INDIA = [1, 2, 3, 4, 5, 6].map((n) => job(`in-${n}`, 50 + n, { location: "Bengaluru, India", country_code: "IN", country: "IN", job_type: "full-time" }));
const NEWEST = [1, 2, 3, 4, 5, 6].map((n) => job(`us-${n}`, n, { location: "Austin, TX", country_code: "US", country: "US", job_type: "contract", remote: false, remote_scope: "onsite" }));

let GET: (r: Request) => Promise<Response>;
const ask = async (qs = "") => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?pageSize=5&country_code=IN&jobType=contract${qs}`, { headers: { Authorization: "Bearer t" } }));
  const body = await res.json();
  return {
    status: res.status, ids: (body.jobs ?? []).map((j: any) => j.id), relaxed: body.relaxed, header: res.headers.get("x-cm-relaxed"),
    rows: (body.jobs ?? []).map((j: any) => j.tierProvenance),
  };
};

beforeAll(async () => {
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);
beforeEach(() => {
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true", EXPERIENCE_BANDS_ENABLED: "true", CM_INDUSTRY_FILTER_RPC: "1", PREFERENCE_EXCLUSIONS_ENABLED: "true",
  })) vi.stubEnv(k, v);
  vi.stubEnv("RECOMMENDED_QUERY_BUDGET_MS", undefined);
  Object.assign(state, { jobs: [...NEWEST, ...IN_INDIA], lateMs: 0, countryReads: 0 });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("the country-only last resort at the default budget", () => {
  it("the read is sent, though its 900ms is under the default floor", async () => {
    await ask();
    expect(state.countryReads).toBe(1);
  });

  it("fills the page with the reader's own country instead of a 503", async () => {
    const { status, ids } = await ask();
    expect({ status, ids }).toEqual({ status: 200, ids: ["in-1", "in-2", "in-3", "in-4", "in-5"] });
  });

  it("gives the same page on time and one millisecond late", async () => {
    const onTime = await ask();
    state.lateMs = 1;
    expect(await ask()).toEqual(onTime);
    expect(onTime.status).toBe(200);
  });

  it("is still refused when 300ms of its 900 are left", async () => {
    state.lateMs = 600;
    const { status } = await ask();
    expect({ status, sent: state.countryReads }).toEqual({ status: 503, sent: 0 });
  });
});

describe("the country-only last resort names each filter it dropped", () => {
  it.each([
    ["job type alone", "", "", "Job type"],
    ["the years band", "&yearsBands=0-1", "experience", "Experience"],
    ["level", "&level=senior", "seniority", "Level"],
    ["the title-based experience", "&experience=senior", "seniority", "Level"],
    ["a city", "&location=Pune", "place", "Location"],
    ["work model", "&workModel=onsite", "work_model", "Work model"],
    ["the remote-only switch", "&remoteOnly=true", "work_model", "Work model"],
    ["a salary floor", "&salaryMin=900000", "salary", "Salary"],
    ["date posted", "&datePosted=24h", "date", "Date posted"],
    ["required years", "&yearsMin=8", "required_years", "Required years"],
    ["search words", "&q=nurse", "search", "Search words"],
    ["source type", "&sourceType=direct", "source_type", "Source type"],
    ["a company", "&company=Acme", "company", "Company"],
    ["included companies", "&includeCompany=Acme", "included_companies", "Included companies"],
    ["excluded companies", "&excludeCompany=Co%20in-1", "excluded_companies", "Excluded companies"],
    ["excluded title words", "&excludeTitle=Frontend", "excluded_titles", "Excluded title words"],
    ["industry", `&industriesInclude=${encodeURIComponent('["cybersecurity"]')}`, "industry", "Industry"],
    ["job exclusions", "&excludeStaffing=true", "job_exclusions", "Job exclusions"],
    ["a category it keeps", "&category=engineering", "", ""],
  ])("%s", async (_what, qs, name, label) => {
    const page = await ask(qs);
    const names = name ? ["job_type", name] : ["job_type"];
    expect(page.ids).toHaveLength(5);
    expect(page.rows).toEqual(page.ids.map(() => ({ tier: 1, relaxations: names })));
    expect(page.header).toBe(names.join(","));
    expect(page.relaxed).toEqual({ rungs: names, labels: name ? ["Job type", label] : ["Job type"] });
  });

  it("reports other_countries when served rows fall outside the explicit country_code filter", async () => {
    state.jobs = [...IN_INDIA];
    const res = await GET(new Request("http://localhost/api/jobs/recommended?pageSize=5&country_code=US&locations=India", {
      headers: { Authorization: "Bearer t" },
    }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect((body.jobs ?? []).length).toBeGreaterThan(0);
    expect((body.jobs ?? []).some((j: any) => String(j.id).startsWith("in-"))).toBe(true);
    expect(res.headers.get("x-cm-relaxed")).toBe("other_countries");
    expect(body.relaxed).toEqual({ rungs: ["other_countries"], labels: ["Country"] });
  });
});
