// Cold guest narrow requests (e.g. roles=Sitecore Developer&country_code=IN) can hand out a
// `t1||<uuid>` cursor with `hasNextPage: true` even when the next read with that cursor yields zero
// rows and `hasNextPage: false`. A page that hands out a `t1||` cursor must agree with the page
// that cursor fetches: if the next read yields no rows, the page that would have handed it out
// must not report `hasNextPage: true`.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr, evalPostgrestNode } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  // When true, the first strict pool read advances Date.now past the tier budget (simulating a cold slow key).
  exhaustBudgetOnPoolRead: false,
}));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      if (state.exhaustBudgetOnPoolRead && table.startsWith("jobs")) {
        state.exhaustBudgetOnPoolRead = false;
        const baseNow = Date.now();
        vi.spyOn(Date, "now").mockImplementation(() => baseNow + 10_000);
      }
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
      return { data, error: null };
    };
    const b: any = new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
          if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
          if (prop === "not") return (c: string, op: string, v: unknown) => (preds.push((r) => evalPostgrestNode(`${c}.${op}.${v}`, r) === false), b);
          if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
          if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
          if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (v === "null" || v === null ? r[c] == null : String(r[c]) === String(v))), b);
          if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
          if (prop === "gt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] > v), b);
          if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
          if (prop === "lt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] < v), b);
          if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
          if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
          if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
          if (prop === "limit") return (n: number) => ((range = [0, n - 1]), b);
          if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
          return () => b;
        },
      }
    );
    return b;
  }
  const client = {
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }),
    },
    from,
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/jobs/ladderTailRead", () => ({ readLadderTail: async (run: () => Promise<any>) => await run() }));

const CURSOR_SECRET = "service-role-fake";
const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const makeJob = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: uid(n),
  company: `Co ${n}`,
  company_id: `co_${n}`,
  title: "Sitecore Developer",
  category: "engineering",
  location: "Bengaluru, India",
  country_code: "IN",
  country: "IN",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  salary_min: null,
  salary_max: null,
  currency: "INR",
  salary_period: "yearly",
  salary_text: "",
  skills: ["Sitecore", "C#"],
  source_type: "direct",
  source: "direct",
  status: "active",
  is_active: true,
  posted_at: new Date(base - n * 3600_000).toISOString(),
  created_at: new Date(base - n * 3600_000).toISOString(),
  ...overrides,
});

let GET: (r: Request) => Promise<Response>;

const get = async (qs: string) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`));
  return { status: res.status, relaxed: res.headers.get("x-cm-relaxed"), body: (await res.json()) as any };
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: CURSOR_SECRET,
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  state.exhaustBudgetOnPoolRead = false;
  delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
  process.env.TIER_CONTINUATION_ENABLED = "true";
  process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
});

afterEach(() => {
  vi.restoreAllMocks();
  delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
  delete process.env.TIER_CONTINUATION_ENABLED;
  delete process.env.CM_EXCLUDED_SKILLS_KEYS;
});

afterAll(() => {
  delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
  delete process.env.TIER_CONTINUATION_ENABLED;
  delete process.env.CM_EXCLUDED_SKILLS_KEYS;
});

describe("t1|| continuation cursor agrees with its next page", () => {
  it("cold guest narrow query whose tier budget ran out does not report hasNextPage: true with a t1|| cursor when page two is empty", async () => {
    // 8 matching Indian Sitecore Developer rows, all undated (so the strict anchor is t1||<uuid>).
    // No other rows exist in the corpus.
    const rows = Array.from({ length: 8 }, (_, i) => makeJob(100 + i, { posted_at: null }));
    state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [] };
    state.exhaustBudgetOnPoolRead = true;

    const p1 = await get("roles=Sitecore%20Developer&country_code=IN&pageSize=25");
    expect(p1.status).toBe(200);
    expect(p1.body.jobs).toHaveLength(8);
    expect(p1.relaxed).toBe("none");

    // Restore the clock for page two so it runs normally and reports the true empty continuation.
    vi.restoreAllMocks();

    if (p1.body.nextCursor && String(p1.body.nextCursor).startsWith("t1||")) {
      const p2 = await get(`roles=Sitecore%20Developer&country_code=IN&pageSize=25&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
      expect(p2.status).toBe(200);
      if ((p2.body.jobs || []).length === 0) {
        expect(p1.body.hasNextPage).toBe(false);
      }
    }
    // Directly assert page one did not promise more than exists.
    expect(p1.body.hasNextPage).toBe(false);
  });

  it("dbPaging null-segment head (t1||ffffffff-...) does not promise a next page when the only null-posted row is excluded by admitRows", async () => {
    process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
    const dated = Array.from({ length: 8 }, (_, i) => makeJob(200 + i));
    // Only null-posted row in India carries an excluded skill, so raw query finds it but admitRows drops it.
    const excludedNull = makeJob(999, { posted_at: null, skills: ["python"] });
    state.tables = { jobs: [...dated, excludedNull], jobs_public: [...dated, excludedNull], subscriptions: [], user_preferences: [] };

    const qs = `roles=Sitecore%20Developer&country_code=IN&pageSize=25&excludedSkills=${encodeURIComponent(JSON.stringify(["python"]))}`;
    const p1 = await get(qs);
    expect(p1.status).toBe(200);
    expect(p1.body.jobs).toHaveLength(8);
    expect(p1.relaxed).toBe("none");

    if (p1.body.nextCursor && String(p1.body.nextCursor).startsWith("t1||")) {
      const p2 = await get(`${qs}&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
      expect(p2.status).toBe(200);
      expect(p2.body.jobs).toHaveLength(0);
      expect(p2.body.hasNextPage).toBe(false);
      // Page one must agree with page two.
      expect(p1.body.hasNextPage).toBe(false);
    }
    expect(p1.body.hasNextPage).toBe(false);
  });

  it("strict continuation that hands out a t1|| cursor on a short page must not promise more when no admitted row remains below it", async () => {
    // 1 kept undated row + 25 excluded undated rows below it (window.take = 26 -> windowFull = true),
    // leaving zero admitted rows below the anchor.
    const kept = makeJob(500, { posted_at: null, skills: ["Sitecore"] });
    const excludedBelow = Array.from({ length: 25 }, (_, i) =>
      makeJob(400 + i, { posted_at: null, skills: ["python"] })
    );
    state.tables = { jobs: [kept, ...excludedBelow], jobs_public: [kept, ...excludedBelow], subscriptions: [], user_preferences: [] };

    const incoming = await signFeedTailCursor({ at: null, id: uid(999) }, CURSOR_SECRET);
    const qs = `roles=Sitecore%20Developer&country_code=IN&pageSize=25&excludedSkills=${encodeURIComponent(JSON.stringify(["python"]))}`;
    const p1 = await get(`${qs}&cursor=${encodeURIComponent(incoming)}`);
    expect(p1.status).toBe(200);
    expect(p1.body.jobs).toHaveLength(1);

    if (p1.body.nextCursor && String(p1.body.nextCursor).startsWith("t1||")) {
      const p2 = await get(`${qs}&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
      expect(p2.status).toBe(200);
      if ((p2.body.jobs || []).length === 0) {
        expect(p1.body.hasNextPage).toBe(false);
      }
    }
    expect(p1.body.hasNextPage).toBe(false);
  });

  it("still hands out a t1|| cursor with hasNextPage: true when an admitted undated row actually exists below it", async () => {
    const kept = makeJob(500, { posted_at: null, skills: ["Sitecore"] });
    const excludedBetween = Array.from({ length: 25 }, (_, i) =>
      makeJob(400 + i, { posted_at: null, skills: ["python"] })
    );
    const nextRow = makeJob(100, { posted_at: null, skills: ["Sitecore"] });
    state.tables = { jobs: [kept, ...excludedBetween, nextRow], jobs_public: [kept, ...excludedBetween, nextRow], subscriptions: [], user_preferences: [] };

    const incoming = await signFeedTailCursor({ at: null, id: uid(999) }, CURSOR_SECRET);
    const qs = `roles=Sitecore%20Developer&country_code=IN&pageSize=25&excludedSkills=${encodeURIComponent(JSON.stringify(["python"]))}`;
    const p1 = await get(`${qs}&cursor=${encodeURIComponent(incoming)}`);
    expect(p1.status).toBe(200);
    expect(p1.body.jobs).toHaveLength(1);
    expect(p1.body.hasNextPage).toBe(true);
    expect(String(p1.body.nextCursor)).toMatch(/^t1\|\|/);

    const p2 = await get(`${qs}&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.status).toBe(200);
    expect(p2.body.jobs.map((j: any) => j.id)).toContain(nextRow.id);
  });
});
