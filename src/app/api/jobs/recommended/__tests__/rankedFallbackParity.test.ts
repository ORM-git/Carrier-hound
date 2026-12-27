/**
 * Row 261: one guard for a pattern rather than a fourth fix.
 *
 * Three defects on 20 Dec were the same shape - a fallback branch missing a step the ranked path takes: the open-row
 * picker saw only masked rows and opened none (#2977), the tail and continuation appended rows the page already held
 * (#2984, row 260), and a row opened on the fallback still printed the masked employer (#262). Each was found live, one
 * at a time. This drives one request down each path over one fixture and compares the observable page, so the next one
 * is found here instead.
 *
 * What is compared, and what deliberately is not: the deadline fallback serves the recent read, so its rows are not the
 * ranked rows and demanding the same ids would encode a falsehood. What must hold on both pages is what a reader can
 * observe regardless of which rows arrived: no posting twice, every card carrying the fields it prints, an open row
 * naming its employer, and the x-cm-* markers that explain the answer travelling together.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  users: {} as Record<string, { id: string; email: string; user_metadata: Record<string, unknown> }>,
  tables: {} as Record<string, any[]>,
}));

vi.mock("@supabase/supabase-js", async () => {
  const { matchesPostgrestOr: orMatch } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let limit: number | null = null;
    // The column list, honoured. A fake that returns every column cannot see the defect this guard exists for: a
    // fallback query that forgets a column the card prints looks identical to one that asks for it.
    let selected: string | null = null;
    const project = (row: any) => {
      if (!selected || selected.trim() === "*") return row;
      const cols: string[] = [];
      let depth = 0, cur = "";
      for (const ch of selected) {
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (ch === "," && depth === 0) { cols.push(cur); cur = ""; continue; }
        cur += ch;
      }
      cols.push(cur);
      const out: any = {};
      for (const raw of cols) {
        const token = raw.trim();
        if (!token) continue;
        const name = token.includes("(") ? token.slice(0, token.indexOf("(")).trim() : token;
        if (name in row) out[name] = row[name];
      }
      return out;
    };
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data = [...data].sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      const count = data.length;
      if (range) data = data.slice(range[0], range[1] + 1);
      else if (limit !== null) data = data.slice(0, limit);
      return { data: data.map(project), count, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "neq") return (c: string, v: unknown) => (preds.push((r) => r[c] !== v), b);
        if (prop === "in") return (c: string, vs: unknown[]) => (preds.push((r) => vs.includes(r[c])), b);
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => orMatch(`${c}.ilike.${p}`, r)), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => orMatch(expr, r)), b);
        if (prop === "not") return (c: string, op: string, v: any) => (preds.push((r) => orMatch(`${c}.not.${op}.${v}`, r)), b);
        if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "limit") return (n: number) => ((limit = n), b);
        if (prop === "select") return (cols: string) => { if (typeof cols === "string" && cols.trim() && cols.trim() !== "*") selected = cols; return b; };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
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
      getSession: async () => ({ data: { session: null }, error: null }),
    },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const day = (n: number) => new Date(Date.UTC(2026, 11, 20 - n)).toISOString();
const job = (i: number, o: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
  title: `Engineer ${i}`,
  company: `Company ${i}`,
  companies: { name: `Company ${i}`, logo_url: null },
  company_id: `co_${i}`,
  category: "engineering", country_code: "IN", country: "IN", verified: true,
  posted_at: day(i), first_seen_at: day(i), created_at: day(i),
  salary_min: 1200000, salary_max: 1800000, currency: "INR", salary_period: "year", salary_text: "12L - 18L",
  apply_url: `https://careers.example.com/apply/${i}`, description: "Builds engineer tooling",
  skills: ["TypeScript"], status: "active", is_active: true, job_type: "full-time",
  remote: false, remote_scope: "onsite", location: `City ${i}, India`, ...o,
});
const JOBS = Array.from({ length: 8 }, (_, i) => job(i + 1));

let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    LOCK_LOCATION_SALARY_ENABLED: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);

beforeEach(() => {
  state.users = { "tok-free": { id: "u_free", email: "free@example.com", user_metadata: {} } };
  state.tables = { jobs: JOBS.map((j) => ({ ...j })), jobs_public: JOBS.map((j) => ({ ...j })), subscriptions: [] };
});
afterEach(() => { delete (globalThis as any).__mockSupabaseClient; });

const MASKED_EMPLOYER = "Verified Employer";

/** What a reader can observe about a page, whichever path produced it. */
export interface ObservablePage {
  /** Every card id on the page, in the order served. */
  ids: string[];
  /** The ids of the cards drawn open (the reader sees the employer). */
  openIds: string[];
  /** Ids that appear more than once on the page. */
  duplicateIds: string[];
  /** Per card, the fields the card prints that arrived missing or unprintable. */
  missingFields: string[];
  /** The x-cm-* response headers present, sorted. */
  markers: string[];
}

const REQUIRED_CARD_FIELDS = ["id", "title", "company"] as const;

export function observablePage(body: any, res: Response): ObservablePage {
  const rows: any[] = Array.isArray(body?.jobs) ? body.jobs : [];
  const ids = rows.map((r) => String(r?.id ?? ""));
  const seen = new Map<string, number>();
  for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
  const duplicateIds = [...seen.entries()].filter(([, n]) => n > 1).map(([id]) => id);
  const missingFields: string[] = [];
  for (const row of rows) {
    const id = String(row?.id ?? "?");
    for (const field of REQUIRED_CARD_FIELDS) {
      const value = row?.[field];
      if (typeof value !== "string" || value.trim() === "") missingFields.push(`${id}:${field}`);
    }
    if (typeof row?.comp_masked !== "boolean") missingFields.push(`${id}:comp_masked`);
    // An open card prints the employer. A card drawn open that still carries the masked literal is the #262 shape:
    // it looks open and tells the reader nothing, which is worse than staying masked.
    if (row?.comp_masked === false && row?.company === MASKED_EMPLOYER) missingFields.push(`${id}:open-row-names-no-employer`);
  }
  const markers = [...res.headers.keys()].filter((k) => k.toLowerCase().startsWith("x-cm-")).sort();
  return { ids, openIds: rows.filter((r) => r?.comp_masked === false).map((r) => String(r?.id)), duplicateIds, missingFields, markers };
}

/** The differences that mean a branch skipped a step its sibling takes. Empty means parity. */
export function parityViolations(page: ObservablePage, label: string): string[] {
  const out: string[] = [];
  if (page.ids.length === 0) out.push(`${label}: the page carries no cards at all`);
  if (page.duplicateIds.length) out.push(`${label}: a posting appears twice (${page.duplicateIds.join(", ")})`);
  if (page.missingFields.length) out.push(`${label}: a card is missing what it prints (${page.missingFields.join(", ")})`);
  return out;
}

const freeRequest = (url = "http://localhost/api/jobs/recommended?page=1&pageSize=8") =>
  new Request(url, { headers: { Authorization: "Bearer tok-free" } });

async function rankedPage(url = "http://localhost/api/jobs/recommended?page=1&pageSize=8") {
  const res = await recommended(freeRequest(url));
  const body = await res.json();
  return { res, body, page: observablePage(body, res) };
}

async function fallbackPage(url = "http://localhost/api/jobs/recommended?page=1&pageSize=8") {
  const { cheapDegradedResponse } = await import("@/lib/jobs/deadlineFallback");
  const { recommendationTiming } = await import("@/lib/jobs/recommendationTiming");
  const req = freeRequest(url);
  const res = await cheapDegradedResponse(
    req, recommendationTiming(null), 900, 800, undefined,
    { isPro: false, userId: "u_free", answers: null },
    { server: [], stage: [], on: false }, Date.now() + 3000,
  );
  const body = await res.json();
  return { res, body, page: observablePage(body, res) };
}

describe("a fallback branch and its ranked sibling over one fixture", () => {
  it("neither page repeats a posting, loses a field a card prints, or draws an open card with no employer", async () => {
    const ranked = await rankedPage();
    const fallback = await fallbackPage();
    // The fixture has to produce cards on both paths, or the comparison proves nothing.
    expect(ranked.page.ids.length).toBeGreaterThan(0);
    expect(fallback.page.ids.length).toBeGreaterThan(0);
    expect([...parityViolations(ranked.page, "ranked"), ...parityViolations(fallback.page, "fallback")]).toEqual([]);
  });

  it("both pages open the same number of rows for the same Free reader", async () => {
    const ranked = await rankedPage();
    const fallback = await fallbackPage();
    // Owner rule 19 Dec: five of page one, and the count is the rule - so a branch that opens none or all reds here.
    expect(ranked.page.openIds.length).toBe(5);
    expect(fallback.page.openIds.length).toBe(ranked.page.openIds.length);
  });

  it("the markers that explain an answer travel together on the degraded page", async () => {
    const fallback = await fallbackPage();
    expect(fallback.page.markers).toContain("x-cm-degraded");
    // An answer that was cut has to say where its scores came from and what it dropped, in the same breath.
    expect(fallback.page.markers).toContain("x-cm-answers-source");
    expect(fallback.page.markers).toContain("x-cm-relaxed");
  });
});

describe("the guard itself reds on the shapes it exists to catch", () => {
  const page = (over: Partial<ObservablePage> = {}): ObservablePage => ({
    ids: ["a", "b"], openIds: ["a"], duplicateIds: [], missingFields: [], markers: ["x-cm-degraded"], ...over,
  });

  it("passes a page that is whole", () => {
    expect(parityViolations(page(), "fallback")).toEqual([]);
  });

  it("reds on a repeated posting", () => {
    expect(parityViolations(page({ duplicateIds: ["a"] }), "fallback")).toEqual([
      "fallback: a posting appears twice (a)",
    ]);
  });

  it("reds on a card missing a field it prints", () => {
    expect(parityViolations(page({ missingFields: ["a:company"] }), "fallback")).toEqual([
      "fallback: a card is missing what it prints (a:company)",
    ]);
  });

  it("reds on a page with no cards at all", () => {
    expect(parityViolations(page({ ids: [], openIds: [] }), "fallback")).toEqual([
      "fallback: the page carries no cards at all",
    ]);
  });
});

it.each(["q", "search"])("does not replace explicit %s with 25 newer non-matches at the deadline", async (param) => {
  const decoys = Array.from({ length: 25 }, (_, index) => job(index + 1, {
    title: `Warehouse Associate ${index + 1}`,
    description: "Coordinates inventory and inventory shipments.",
  }));
  const matching = job(26, {
    title: "Pediatric Oncology Nurse",
    description: "Pediatric oncology nurse for inpatient care.",
  });
  state.tables.jobs = [...decoys, matching];
  state.tables.jobs_public = [...decoys, matching];
  const { res, body, page } = await fallbackPage(
    `http://localhost/api/jobs/recommended?page=1&pageSize=25&${param}=oncology`,
  );
  expect(res.status).toBe(200);
  if (page.ids.length === 0) {
    expect(body.totalCount).toBeNull();
    expect(body.degraded).toBe("deadline-search-unavailable");
    expect(res.headers.get("x-cm-degraded")).toBe(body.degraded);
    expect(body.error).toMatch(/search took too long to return matching jobs/i);
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(body.nextCursor).toBeUndefined();
  } else {
    expect(page.ids, `deadline HTTP ${res.status}, ${page.ids.length} rows, order=${body.order}, relaxed=${res.headers.get("x-cm-relaxed")}, first title=${body.jobs[0]?.title}`).toEqual([matching.id]);
  }
});
