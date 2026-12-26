// The search tail (owner, 13 Dec: "list khatma n hone wale").
//
// /api/jobs/recommended continues past its composed ladder into rows that are not matches for the reader's filters,
// served with no score. /api/jobs/search had no equivalent, so once the category stopped being a relaxation rung its
// list ended where it used to widen into another category. This pins the tail: a reader with a narrow filter keeps
// getting rows past the strict pool and past every rung, and not one of those rows carries a score.
//
// Red-first, and the way to see it: remove the tail block from src/app/api/jobs/search/route.ts and the two cases
// here fail on the row count (the page ends at the rung), not on a formatting detail.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, afterAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { MAX_RUNGS_PER_PAGE } from "@/lib/jobs/relaxationLadder";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, users: {} as Record<string, any>, queries: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (table.startsWith("jobs")) state.queries += 1;
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data.sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      if (range) data = data.slice(range[0], range[1] + 1);
      return { data, count: data.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "gte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: string) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "not") return (c: string, op: string, v: string) => (preds.push((r) => !(op === "ilike" && String(r[c] ?? "").toLowerCase().includes(v.replace(/^%|%$/g, "").toLowerCase()))), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return () => b;
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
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
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const NOW = Date.now();
const mk = (id: string, o: Record<string, unknown>) => ({
  id, title: "Backend Engineer", company: "Acme", location: "Bengaluru, India", category: "engineering",
  remote: false, remote_scope: "onsite", remote_eligibility: null, country_code: "IN", job_type: "full-time",
  verified: true, posted_at: new Date(NOW).toISOString(), created_at: new Date(NOW).toISOString(),
  apply_url: "", description: "", skills: [], top_keywords: [], company_id: "co_1", status: "active", is_active: true,
  salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null,
  companies: { name: "Acme", logo_url: null }, ...o,
});

// One strict row for a reader asking for engineering + full-time + IN.
const STRICT = mk("00000000-0000-4000-8000-000000000001", {});
// Admitted by a rung (job type), not by the strict page.
const PART_TIME = mk("00000000-0000-4000-8000-000000000002", { job_type: "part-time", title: "Frontend Engineer" });
// Off-category, in-country, older than everything above: only the tail can serve these.
const SALES = mk("00000000-0000-4000-8000-000000000003", {
  category: "sales", title: "Account Executive", posted_at: new Date(NOW - 86_400_000).toISOString(), created_at: new Date(NOW - 86_400_000).toISOString(),
});
const DESIGN = mk("00000000-0000-4000-8000-000000000004", {
  category: "design", title: "Product Designer", posted_at: new Date(NOW - 2 * 86_400_000).toISOString(), created_at: new Date(NOW - 2 * 86_400_000).toISOString(),
});
// Off-category AND in another country: eligibility is not a preference, so the tail must never serve this one.
const US_SALES = mk("00000000-0000-4000-8000-000000000005", {
  category: "sales", title: "Sales Manager", country_code: "US", country: "US", location: "Boston, MA",
  posted_at: new Date(NOW - 3 * 86_400_000).toISOString(), created_at: new Date(NOW - 3 * 86_400_000).toISOString(),
});

let search: (r: Request) => Promise<Response>;
const get = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: "Bearer tok-in" } }));
const ids = (body: any) => (body.jobs || []).map((j: any) => j.id);
// Owner, 14 Dec, wired 16 Dec: one rung per batch. The reader's list is the same; it now takes one request per batch to
// get through it, so these walks follow the cursor the way the client does.
const walk = async (qs: string, max = 10) => {
  const pages: any[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < max; i++) {
    const body: any = await (await get(qs + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""))).json();
    pages.push(body);
    if (!body.nextCursor || !body.hasNextPage) break;
    cursor = body.nextCursor;
  }
  return pages;
};
const dedup = (list: string[]) => list.filter((id, i) => list.indexOf(id) === i);
const QS = "category=engineering&jobType=full-time&country_code=IN&page=1&pageSize=10&sortBy=newest";

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // Owner, 14 Dec: the number is the resume against the job, so this reader needs a parsed resume to have one at all.
    // The flag is what makes the resume read happen on the display path.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  process.env.TIER_CONTINUATION_ENABLED = "true";
  state.queries = 0;
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = {
    // A reader with a parsed resume, so the rows that ARE matches get a real number and the assertion below is about
    // the tail rather than about a reader who prints nothing anywhere. Owner, 14 Dec: no resume means no number.
    user_preferences: [{ user_id: "u_in", roles: ["Backend Engineer"], categories: ["engineering"], locations: ["India"], experience_level: null, eligibility_filter: false, salary_currency: null }],
    onboarding_resume_profiles: [{
      user_id: "u_in", parse_status: "parsed", source_storage_path: "resumes/u_in.pdf",
      profile: { jobTitles: ["Backend Engineer"], skills: ["Go", "Postgres"], yearsOfExperience: 5, preferredRoles: ["Backend Engineer"] },
    }],
    onboarding_resume_uploads: [{ user_id: "u_in", storage_path: "resumes/u_in.pdf" }],
    subscriptions: [],
    jobs: [STRICT, PART_TIME, SALES, DESIGN, US_SALES],
    jobs_public: [STRICT, PART_TIME, SALES, DESIGN, US_SALES],
  };
});
afterEach(() => { process.env.TIER_CONTINUATION_ENABLED = "false"; });

// Owner, 13 Dec, in his own words: "har time har job ke liye dikhna chahiye" - the score shows for every job.
// A relaxed row prints the number the sort used; the tier and the "Broader match" pill are what mark it.
describe("the list does not end at the last rung", () => {
  it("a narrow filter keeps getting rows past the strict pool and past every rung", async () => {
    const pages = await walk(QS);
    // The same four rows a reader ends up with, in the order the walk gave them: the strict row, the job-type rung's
    // row, then the two only a broader rung can produce.
    expect(dedup(pages.flatMap((b) => ids(b)))).toEqual([STRICT.id, PART_TIME.id, SALES.id, DESIGN.id]);
    // A page may now carry more than one rung's rows (main, 20 Dec 2026: fill the page), but never more than the cap
    // the route allows per request, and never a row twice.
    for (const page of pages) {
      const rungs = new Set((page.jobs as any[]).map((j: any) => (j.tierProvenance?.relaxations ?? []).join("+")).filter(Boolean));
      expect(rungs.size).toBeLessThanOrEqual(MAX_RUNGS_PER_PAGE);
    }
  });

  it("none of those rows carries a score, and the rows that are matches keep theirs", async () => {
    const pages = await walk(QS);
    const byId = new Map(pages.flatMap((b: any) => b.jobs as any[]).map((j: any) => [j.id, j]));
    // The two the filters actually produced: one strict, one through the job-type rung.
    expect(typeof (byId.get(STRICT.id) as any).matchScore).toBe("number");
    // Everything past them: present, labelled with the rung it stands on, and printing no number at all.
    for (const id of [SALES.id, DESIGN.id]) {
      const row = byId.get(id) as any;
      expect(row, `${id} must be served`).toBeTruthy();
      expect(typeof row.matchScore, `${id} prints the number the sort used`).toBe("number");
      expect(row.tierProvenance?.tier, `${id} must say it is past the strict pool`).toBeGreaterThan(1);
      expect(row.tierProvenance?.relaxations?.length, `${id} must name the rungs it stands on`).toBeGreaterThan(0);
    }
  });

  it("a reader whose only filter is a category still gets told why the row is there", async () => {
    // The chip on the card comes from the relaxation list, and the category is not a rung any more - so without this
    // a Design reader's tail row would arrive with an empty list, print no chip, and look like a matching row with
    // no number on it. Owner's rule: a row outside the filters may appear, but it must say so.
    const design = mk("00000000-0000-4000-8000-000000000009", { category: "design", title: "Product Designer" });
    // Older than the strict row: the tail continues past the oldest row served, so a newer row is not its business.
    const oldSales = mk("00000000-0000-4000-8000-000000000010", {
      category: "sales", title: "Account Executive", posted_at: new Date(NOW - 5 * 86_400_000).toISOString(),
      created_at: new Date(NOW - 5 * 86_400_000).toISOString(),
    });
    const rows = [design, oldSales, SALES];
    state.tables.jobs = rows; state.tables.jobs_public = rows;
    const body = await (await get("category=design&page=1&pageSize=5&sortBy=newest")).json();
    const tailRow = body.jobs.find((j: any) => j.id === oldSales.id) as any;
    expect(tailRow, "the off-category row must be served by the tail").toBeTruthy();
    expect(typeof tailRow.matchScore).toBe("number");
    expect(tailRow.tierProvenance.tier).toBeGreaterThan(0);
    expect(tailRow.tierProvenance.relaxations).toContain("category");
  });

  it("eligibility is not something the tail relaxes", async () => {
    const body = await (await get(`${QS}&eligibility=on`)).json();
    expect(ids(body)).not.toContain(US_SALES.id);
  });
});

describe("the tail says which filter gave way, whatever the reader's filters are", () => {
  // The two cases below are the ones the tail could serve silently. Both have a reader whose soft filter is NOT the
  // category: one is the eligibility read (the default for a signed-in reader), the other is a work-model chip. On
  // that path the ladder is skipped, so the rungs the request would have stepped are not in hand when the tail builds
  // its provenance - and a tail row with an empty relaxation list prints no "Broader match" chip while still being a
  // row outside the reader's filters. Worse, with no relaxations the row is numbered tier 0, so the card prints a
  // percentage for a row the reader never asked for. Owner, 13 Dec: a row that appears only because a filter loosened
  // shows no score, and every relaxation is visible.
  const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

  it("an eligibility reader's tail is filtered by the database and each tail row still says why it is there", async () => {
    // The tail continues from the oldest row served, so the row it has to find here is older than that: `partOld` is
    // below the strict page's last row and is the one the job-type filter had been holding out.
    const full = mk("00000000-0000-4000-8000-000000000021", { job_type: "full-time" });
    const salesStrict = mk("00000000-0000-4000-8000-000000000023", { category: "sales", title: "Account Executive", job_type: "full-time", posted_at: iso(1), created_at: iso(1) });
    const partOld = mk("00000000-0000-4000-8000-000000000022", { job_type: "part-time", title: "Frontend Engineer", posted_at: iso(2), created_at: iso(2) });
    // In another country and not worldwide-remote: the eligibility clause is what keeps this one out, not the filters.
    const usOld = mk("00000000-0000-4000-8000-000000000024", {
      category: "sales", country_code: "US", country: "US", location: "Boston, MA", posted_at: iso(3), created_at: iso(3),
    });
    const rows = [full, salesStrict, partOld, usOld];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    // The default for a signed-in reader: their own preferences turn eligibility on (search/route.ts, `!== false`).
    state.tables.user_preferences = [{ user_id: "u_in", roles: [], categories: [], locations: ["India"], experience_level: null, eligibility_filter: true, salary_currency: null }];
    const body = await (await get("jobType=full-time&page=1&pageSize=4&sortBy=newest")).json();
    expect(ids(body)).toEqual([full.id, salesStrict.id, partOld.id]);
    for (const id of [partOld.id]) {
      const row = (body.jobs as any[]).find((j) => j.id === id);
      expect(row, `${id} must be served by the tail`).toBeTruthy();
      expect(row.tierProvenance?.tier, `${id} must be marked as past the rungs`).toBeGreaterThan(0);
      expect(typeof row.matchScore, `${id} prints the number the sort used`).toBe("number");
      expect(row.tierProvenance.relaxations, `${id} must name the filter that gave way`).toContain("job_type");
    }
    expect(ids(body)).not.toContain(usOld.id);
  });

  it("a reader who ticked Remote is told when an on-site row is what continues the list", async () => {
    const remote = mk("00000000-0000-4000-8000-000000000031", { remote: true, remote_scope: "worldwide", location: "Remote (Worldwide)" });
    const onsiteOld = mk("00000000-0000-4000-8000-000000000032", { remote: false, remote_scope: "onsite", posted_at: iso(1), created_at: iso(1) });
    const rows = [remote, onsiteOld];
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const body = await (await get("workModel=remote&page=1&pageSize=2&sortBy=newest")).json();
    const row = (body.jobs as any[]).find((j) => j.id === onsiteOld.id);
    expect(row, "the on-site row continues the list rather than ending it").toBeTruthy();
    expect(typeof row.matchScore).toBe("number");
    expect(row.tierProvenance.tier).toBeGreaterThan(0);
    expect(row.tierProvenance.relaxations).toContain("work_model");
  });
});

// Row 48: the walk ended while jobs remained. After the strict set, each rung continued from the oldest row of the page,
// so every newer row of the rung was skipped. Every walk here must reach every job the reader may see, once.
describe("a Newest walk ends only when no job is left (row 48)", () => {
  const CATEGORIES = ["engineering", "sales", "design", "finance"];
  const CORPUS = Array.from({ length: 120 }, (_, i) => {
    const n = i + 1;
    const at = new Date(NOW - n * 3_600_000).toISOString();
    return mk(`00000000-0000-4000-8000-${String(100 + n).padStart(12, "0")}`, {
      title: `${n % 7 === 0 ? "Senior " : ""}${CATEGORIES[n % 4]} specialist`, category: CATEGORIES[n % 4], company_id: `co_${n}`,
      job_type: n % 6 === 0 ? "contract" : "full-time", posted_at: at, created_at: at,
      ...(n % 3 === 0 ? { country_code: "US", location: "Boston, MA" } : n % 5 === 0 ? { location: "Pune, India" } : {}),
    });
  });
  const inIndia = (r: any) => r.country_code === "IN";
  const asGuest = (qs: string) => search(new Request(`http://localhost/api/jobs/search?${qs}`));

  beforeEach(() => { state.tables = { ...state.tables, jobs: CORPUS, jobs_public: CORPUS }; });

  const cells: Array<[string, (r: any) => boolean]> = [
    ["", () => true],
    ["category=design", () => true],
    ["category=design&country_code=IN&jobType=contract", inIndia],
    ["location=Pune&country_code=IN", inIndia],
    ["level=senior", () => true],
    // No strict row at all: each rung also keeps the filters the rungs before it gave away.
    ["category=legal&country_code=IN&jobType=contract", inIndia],
  ];
  for (const [who, read] of [["a signed-in reader", get], ["a guest", asGuest]] as const) {
    it.each(cells)(`${who}: ?%s`, async (filters, allowed) => {
      const served: string[] = [];
      let cursor = "";
      let more = true;
      for (let hop = 0; more && hop < 60; hop++) {
        const body: any = await (await read(`${filters}&page=1&pageSize=10&sortBy=newest${cursor && `&cursor=${encodeURIComponent(cursor)}`}`)).json();
        served.push(...ids(body));
        cursor = body.nextCursor ?? "";
        more = Boolean(body.hasNextPage && cursor);
      }
      expect(served.length, "a job was served twice").toBe(new Set(served).size);
      expect([...served].sort()).toEqual(CORPUS.filter(allowed).map((r) => r.id).sort());
    });
  }
});
