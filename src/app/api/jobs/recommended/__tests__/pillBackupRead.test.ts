// Several job-function pills answered with the error card (row 567). Every backup read called the pill function again, so
// a pick that made that function slow had no backup. Mocked Supabase only: the function hangs or fails, the table answers.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ jobs: [] as any[], saved: [] as any[], pillFunction: "hang" as "hang" | "error" | "ok", tableReads: 0, onlyCountryRead: false }));

vi.mock("@supabase/supabase-js", () => {
  const read = (table: string, viaFunction = false) => {
    const keep: Array<(r: any) => boolean> = [];
    let window: [number, number] | null = null;
    let byCountry = false;
    const answer = () => {
      if (viaFunction && state.pillFunction === "error") return { data: null, error: { message: "canceling statement due to statement timeout" } };
      if (!table.startsWith("jobs")) return { data: table === "subscriptions" ? [PRO] : table === "user_preferences" ? state.saved : [], error: null };
      if (!viaFunction && window) state.tableReads += 1;
      if (state.onlyCountryRead && window && !byCountry) return { data: null, error: { message: "injected read failure" } };
      const rows = state.jobs.filter((r) => (!viaFunction || r.inPick) && keep.every((k) => k(r))).sort((a, b) => (a.posted_at < b.posted_at ? 1 : -1));
      return { data: window ? rows.slice(window[0], window[1] + 1) : rows, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (ok: any, no: any) =>
          viaFunction && state.pillFunction === "hang" ? new Promise(() => {}) : Promise.resolve(answer()).then(ok, no);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: answer().data?.[0] ?? null, error: null });
        if (p === "eq") return (c: string, v: unknown) => (keep.push((r) => r[c] === v), b);
        if (p === "in") return (c: string, v: unknown[]) => ((byCountry = byCountry || c === "country_code"), keep.push((r) => v.includes(r[c])), b);
        if (p === "or") return (e: string) => (keep.push((r) => matchesPostgrestOr(e, r)), b);
        if (p === "gte") return (c: string, v: any) => (keep.push((r) => r[c] >= v), b);
        if (p === "range") return (f: number, t: number) => ((window = [f, t]), b);
        return () => b;
      },
    });
    return b;
  };
  return { createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.invalid" } }, error: null }) },
    from: (table: string) => read(table),
    rpc: (name: string) => read("jobs", name === "jobs_matching_job_function_filter"),
  }) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const PRO = { user_id: "u1", status: "active", plan_id: "monthly", current_period_end: new Date(Date.now() + 9e8).toISOString(), grace_period_end: null, created_at: new Date().toISOString() };
const SOFTWARE = "Software/Internet/AI";
const PICK = ["Data Analyst", "Backend Engineer", "Sales Manager"];

let age = 0;
const job = (id: string, category: string | null, section: string | null, o: Record<string, unknown> = {}) => {
  const at = new Date(Date.now() - (400 + age++) * 3600e3).toISOString();
  return {
    id, title: "Some Title", company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: true, remote_scope: "remote", country_code: "IN", country: "IN",
    location: "Bengaluru, India", source_type: "ats", source: "ats", status: "active", is_active: true, posted_at: at, created_at: at,
    job_function_category: category, job_function_section: section, ...o,
  };
};
const JOBS = [
  job("other-section", SOFTWARE, "Testing"),
  job("same-section-other-category", "Consulting", "Data & Analytics"),
  job("no-function", null, null),
  job("data", SOFTWARE, "Data & Analytics", { inPick: true }),
  job("backend", SOFTWARE, "Backend Engineering"),
  job("sales", "Sales", "Sales Management"),
];
const SECTION_ROWS = ["data", "backend", "sales"];

const url = (qs: string) => `http://localhost/api/jobs/recommended?pageSize=5${qs}`;
const pills = (names: string[]) => `&jobFunctionPill=${encodeURIComponent(names.join("|"))}`;
const request = (qs: string) => new Request(url(qs), { headers: { Authorization: "Bearer t" } });
const shape = async (res: Response) => {
  const body = await res.json();
  return {
    status: res.status, ids: (body.jobs ?? []).map((j: any) => j.id), labels: body.relaxed?.labels ?? [], degraded: body.degraded,
    header: (res.headers.get("x-cm-relaxed") ?? "").split(","), rows: (body.jobs ?? []).map((j: any) => j.tierProvenance?.relaxations ?? null),
  };
};

let GET: (r: Request) => Promise<Response>;
const ask = async (qs: string) => shape(await GET(request(qs)));
/** The answer the route gives when the whole request is out of time. */
const askPastDeadline = async (qs: string) => {
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  return shape(await cheapDegradedResponse(
    request(qs), recommendationTiming(null), 6500, 6500, undefined, { isPro: true, userId: "u1", answers: null } as any,
    { server: [], stage: [], on: false }, Date.now() + 3000,
  ));
};

beforeAll(async () => {
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);
beforeEach(() => {
  for (const [k, v] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true", JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
  })) vi.stubEnv(k, v);
  Object.assign(state, { jobs: JOBS, saved: [], pillFunction: "hang", tableReads: 0, onlyCountryRead: false });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("a pill pick keeps a list when the pill function is slow", () => {
  it.each([["never answers", "hang"], ["is cancelled by the database", "error"]] as const)("three pills, and the function %s: jobs from the pills' sections, and the page names the job function", async (_what, how) => {
    state.pillFunction = how;
    const page = await ask(pills(PICK));
    expect({ status: page.status, ids: page.ids }).toEqual({ status: 200, ids: SECTION_ROWS });
    expect(page.header).toContain("job_function");
    expect(page.labels).toContain("Job function");
    expect(page.rows).toEqual(SECTION_ROWS.map(() => ["slow_search", "job_function"]));
  }, 20000);

  it("one slow pill gets the same", async () => {
    const page = await ask(pills(["Sales Manager"]));
    expect({ status: page.status, ids: page.ids }).toEqual({ status: 200, ids: ["sales"] });
    expect(page.labels).toContain("Job function");
  }, 20000);

  it("a function that answers is the page: no backup row, and no filter is named", async () => {
    state.pillFunction = "ok";
    state.jobs = Array.from({ length: 8 }, (_, i) => job(`pick-${i}`, SOFTWARE, "Data & Analytics", { inPick: true }));
    const page = await ask(pills(PICK));
    expect(page.ids).toHaveLength(5);
    expect(page.header).toEqual(["none"]);
    expect(state.tableReads).toBe(0);
  });

  it("the last read, by the reader's own country alone, keeps the sections and names the job function", async () => {
    state.saved = [{ user_id: "u1", roles: [], locations: ["India"], country: "India", country_code: "IN" }];
    state.onlyCountryRead = true;
    const page = await ask(pills(PICK));
    expect({ status: page.status, ids: page.ids }).toEqual({ status: 200, ids: SECTION_ROWS });
    expect(page.header).toContain("job_function");
  }, 20000);
});

describe("the answer past the deadline", () => {
  it("reads the pills' sections and names the job function, where it was an error card", async () => {
    const page = await askPastDeadline(pills(PICK));
    expect({ status: page.status, ids: page.ids }).toEqual({ status: 200, ids: SECTION_ROWS });
    expect(page.header).toEqual(["job_function"]);
    expect(page.labels).toEqual(["Job function"]);
  });

  it("a pill that is not in the taxonomy is still refused: no unfiltered page under its name", async () => {
    const page = await askPastDeadline(pills(["Data Analyst", "Dragon Tamer"]));
    expect({ status: page.status, ids: page.ids, degraded: page.degraded }).toEqual({ status: 503, ids: [], degraded: "deadline-empty" });
  });

  it("a section picked without a pill gives nothing way", async () => {
    const page = await askPastDeadline(`&jobFunctionSection=${encodeURIComponent("Sales Management")}`);
    expect({ ids: page.ids, header: page.header }).toEqual({ ids: ["sales"], header: ["none"] });
  });
});
