// The per-company cap belongs to the page, not to one branch of the route. Measured live on build 31d12b88
// (commit 31d12b88), 17 Dec, guest, read-only: page 1 under sortBy=newest never exceeded 3 rows from one
// companyGroupId, while page 2 reached 5 and page 3 served 17 of its 25 rows from a single company - 18 across the
// walk, the first four being four different titles stamped inside the same three seconds, i.e. one employer's bulk
// import owning most of a page. capJobsPerCompany is applied in rankPool and in the underfill continuation only; every
// cursor-page producer (the strict continuation keyset read, the rung walk, the tail, dbPaging) served without it.
//
// So the cases below are about parity, not about a formula: page 1 and a cursor page are the same rule, a bulk import
// does not take a page, and hasNextPage follows the capped set rather than the rows the read happened to return.
// Mocked Supabase only, same approach as route.test.ts; never a real database.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr, evalPostgrestNode } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { signFeedTailCursor } from "@/lib/pagination/feedTailCursorSigning";
import { isCompanyMarkRead } from "./jobsReadLabel";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let isOpenCardRead = false;
    // Recognised by its select list, not by the builder method: since 19 Dec the mark read is `.in("id", [...])`, the
    // same method the page's by-id read uses (owner, 19 Dec 2026).
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries += 1;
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
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "select") return (cols: string) => ((isOpenCardRead = isOpenCardRead || isCompanyMarkRead(cols)), b);
        if (prop === "eq") return (c: string, v: unknown) => ((isOpenCardRead = isOpenCardRead || c === "id"), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "not") return (c: string, op: string, v: unknown) => (preds.push((r) => evalPostgrestNode(`${c}.${op}.${v}`, r) === false), b);
        if (prop === "gte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] >= v), b);
        if (prop === "gt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] > v), b);
        if (prop === "lt") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] < v), b);
        if (prop === "lte") return (c: string, v: any) => (preds.push((r) => r[c] != null && r[c] <= v), b);
        if (prop === "is") return (c: string, v: any) => (preds.push((r) => (v === "null" ? r[c] == null : String(r[c]) === String(v))), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free"
      ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null }
      : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/jobs/ladderTailRead", () => ({ readLadderTail: async (run: () => Promise<any>) => await run() }));

// The cursor is signed with the same secret the route reads (SUPABASE_SERVICE_ROLE_KEY).
const CURSOR_SECRET = "service-role-fake";
const HOUR = 36e5;
const base = Date.now() - 5 * 864e5;
const UID = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
// Row i is i hours older than row i-1, so "in the order the composed set already had" is the row index order.
const at = (i: number) => new Date(base - i * HOUR).toISOString();
const row = (i: number, company: string) => ({
  id: UID(i + 1), company: `Co ${i}`, company_id: company, title: "Frontend Developer", category: "engineering",
  location: "Bengaluru, India", country_code: "IN", country: "IN", remote: false, remote_scope: "onsite",
  job_type: "full-time", salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year",
  salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: at(i), created_at: at(i),
});

let GET: (r: Request) => Promise<Response>;
// A guest: no session, no profile, so the route's role gate has nothing to narrow by and every row in the table is
// eligible. That is the reader shape the live walk measured.
const get = async (qs = "", token: string | null = null) => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?page=1&pageSize=25${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() as any };
};
const cursorAt = async (i: number) => signFeedTailCursor({ at: at(i), id: UID(i + 1) }, CURSOR_SECRET);
// Counted by the company_id the fixture gave each row: companyGroupId is a keyed hash, so a test cannot read a
// company out of it, and the wire's `company` is "Verified Employer" for every masked row.
const perCompany = (body: any, companyOf: Map<string, string>) => {
  const counts = new Map<string, number>();
  for (const j of body.jobs) {
    const key = companyOf.get(String(j.id)) ?? `unknown:${j.companyGroupId}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};
const maxPerCompany = (counts: Map<string, number>) => Math.max(0, ...counts.values());

const load = (rows: any[]) => {
  state.tables = { jobs: rows, jobs_public: rows, subscriptions: [], user_preferences: [] };
  const companyOf = new Map<string, string>();
  for (const r of rows) companyOf.set(String(r.id), String(r.company_id));
  return companyOf;
};
// Page one's reader, then three pages by the cursor each one hands back.
const walk = async (pages: number) => {
  const out: Array<{ body: any; counts: Map<string, number> }> = [];
  let first = await get();
  out.push({ body: first.body, counts: new Map() });
  let cursor: string | null = first.body.nextCursor ?? null;
  for (let i = 1; i < pages && cursor; i++) {
    const next: { status: number; body: any } = await get(`&cursor=${encodeURIComponent(cursor)}`);
    out.push({ body: next.body, counts: new Map() });
    cursor = next.body.nextCursor ?? null;
  }
  return out;
};

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: CURSOR_SECRET,
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  // The numbered tail is off for this file: it needs a raw pool read of >= 1000 rows, which a reader with a profile
  // never gets (the pool query narrows by role in SQL) and which for a guest leaves every tail row already-seen.
  // The cursor pages here are the keyset continuation, which is the shape the live walk measured.
  delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  state.jobQueries = 0;
  delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
});
afterAll(() => { delete process.env.RECOMMENDED_FILTERED_DB_PAGING; });

describe("the cap is the page's rule, not a branch's", () => {
  // Rows 0-29 are ordinary employers; rows 30-49 are one employer's bulk import (20 rows, all stamped within a day of
  // each other); everything after is ordinary again.
  const mixed = () => {
    const rows = [];
    for (let i = 0; i < 1100; i++) rows.push(row(i, i >= 30 && i < 50 ? "co_bulk" : `co_${i}`));
    return rows;
  };

  it("page 1 and three cursor pages hold the same cap, counted per company", async () => {
    const companyOf = load(mixed());
    const pages = await walk(4);
    // Four pages of 25 rows, and every one of them under the same cap the first page already keeps.
    expect(pages.length, "the walk hands back a cursor for every page").toBe(4);
    const seen = new Set<string>();
    pages.forEach((p, idx) => {
      expect(p.body.jobs.length, `page ${idx + 1} serves a full page`).toBe(25);
      const counts = perCompany(p.body, companyOf);
      expect(maxPerCompany(counts), `page ${idx + 1} keeps the per-company cap: ${JSON.stringify([...counts])}`).toBeLessThanOrEqual(3);
      for (const j of p.body.jobs) {
        expect(seen.has(String(j.id)), `page ${idx + 1} re-serves ${j.id}`).toBe(false);
        seen.add(String(j.id));
      }
    });
  }, 60000);

  it("a bulk-import block does not take the page, and the rows after it fill it in the order they already had", async () => {
    const companyOf = load(mixed());
    // The cursor sits on the last ordinary row before the block, so the block is the first thing the read returns.
    const { status, body } = await get(`&cursor=${encodeURIComponent(await cursorAt(29))}`);
    expect(status).toBe(200);
    const counts = perCompany(body, companyOf);
    expect(body.jobs.length, "the page is still a page").toBe(25);
    expect(counts.get("co_bulk") ?? 0, `bulk rows on the page: ${JSON.stringify([...counts])}`).toBeLessThanOrEqual(3);
    // Backfill comes forward from the rows just below the block, in the composed order: nothing between row 50 and the
    // last row this page needed may be skipped over in favour of something deeper.
    const served = new Set(body.jobs.map((j: any) => String(j.id)));
    const expected = Array.from({ length: 22 }, (_, k) => UID(50 + k + 1)); // rows 50..71
    const missing = expected.filter((id) => !served.has(id));
    expect(missing, "the rows that fill the page are the next ones in order, not ones from deeper down").toEqual([]);
  }, 60000);
});

describe("hasNextPage follows the capped set", () => {
  it("a page whose rows the cap removed promises them, and the walk ends when all are served", async () => {
    // Nothing below the anchor but the block and one other row: 25 bulk rows then a single ordinary row, and the
    // corpus ends there. Capped, that page is 3 + 1 = 4 rows. The other 22 match the same filters (row 271).
    const rows = [];
    for (let i = 0; i < 30; i++) rows.push(row(i, `co_${i}`));
    for (let i = 30; i < 55; i++) rows.push(row(i, "co_bulk"));
    rows.push(row(55, "co_tail"));
    load(rows);
    const { status, body } = await get(`&cursor=${encodeURIComponent(await cursorAt(29))}`);
    expect(status).toBe(200);
    expect(body.jobs.length, "what the cap kept").toBe(4);
    expect(body.hasNextPage, "22 rows are left").toBe(true);
    const ids = body.jobs.map((j: any) => j.id);
    let last = body;
    for (let i = 0; i < 20 && last.nextCursor; i++) {
      last = (await get(`&cursor=${encodeURIComponent(last.nextCursor)}`)).body;
      expect(last.jobs.length, "the limit holds on every page").toBeLessThanOrEqual(3);
      ids.push(...last.jobs.map((j: any) => j.id));
    }
    expect([ids.length, new Set(ids).size], "every row below the anchor, once").toEqual([26, 26]);
    expect([last.hasNextPage, last.nextCursor ?? null], "and it ends there").toEqual([false, null]);
  }, 60000);
});

describe("the answer says what order it is in, and when it is past the ranked pool", () => {
  it("a ranked page says ranked, and the page that crosses the depth says so", async () => {
    // The contract the owner asked for (22 Dec): a client should never have to infer the order from our source or from a
    // re-sort it happens to apply. `order` describes THIS answer, `orderNext` the page after it, and `orderDepth` says
    // when the walk has left the ranked pool for the recency tail.
    delete process.env.RECOMMENDED_FILTERED_DB_PAGING;
    const rows = Array.from({ length: 60 }, (_, i) => row(i, `co_${i}`));
    load(rows);
    const pages = await walk(5);
    expect(pages[0].body.order, "page 1 is ranked").toBe("ranked");
    expect(pages[1].body.order, "page 2 is the next window of the same ranked list").toBe("ranked");
    const crossing = pages.find((page: any) => page.body.orderDepth === "past-ranked-pool");
    // Gate rule 4: `toBeTruthy` says what was expected when it fails, and the guard is what narrows the type - the
    // expectation alone narrows nothing, so the reads below would be unchecked on a page that is missing.
    expect(crossing, "the walk crosses the pool's depth within five pages").toBeTruthy();
    if (!crossing) throw new Error("expected one page in five to report orderDepth 'past-ranked-pool'");
    expect(crossing.body.order, "and the crossing page says what it is now").toBe("recency");
    expect(crossing.body.orderNext, "and what the page after it will be").toBe("recency");
    for (const page of pages) {
      expect(["ranked", "recency"], "every answer names its order").toContain(page.body.order);
    }
  }, 60000);
});

describe("a relaxed rung is a page like any other", () => {
  // A rung is where one employer's bulk import arrives unshared: a relaxed read is the one that admits rows the
  // strict filters dropped. Reader: India, frontend roles. Rows 0-29 are their strict set; rows 30-69 are one US
  // employer, which only the country rung can serve.
  it("a rung page holds the same per-company cap", async () => {
    const rows = [];
    for (let i = 0; i < 30; i++) rows.push(row(i, `co_${i}`));
    // The country rung serves only worldwide/open remote rows (row 71 T7), so the bulk employer's rows are remote
    // worldwide - otherwise the rung would be dry and this case would pass without a rung ever being served.
    for (let i = 30; i < 70; i++) rows.push({ ...row(i, "co_bulk_us"), country_code: "US", country: "US", location: "Remote", remote: true, remote_scope: "worldwide", remote_eligibility: "worldwide" });
    const companyOf = load(rows);
    state.tables.user_preferences = [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }];
    let cursor: string | null = null;
    const pages: Array<{ body: any }> = [];
    for (let i = 0; i < 5; i++) {
      const res: { status: number; body: any } = await get(cursor ? `&cursor=${encodeURIComponent(cursor)}` : "", "tok-free");
      pages.push({ body: res.body });

      cursor = res.body.nextCursor ?? null;
      if (!cursor) break;
    }
    // Something has to have relaxed for this fixture to be about a rung at all, or the case would pass for the wrong
    // reason - a clean end proves nothing until a relaxation has been seen to happen first. The proof here is a row
    // the strict country filter cannot serve: co_bulk_us is US, and the reader is India.
    const rungPages = pages.filter((p) => p.body.jobs.some((j: any) => companyOf.get(String(j.id)) === "co_bulk_us"));
    expect(rungPages.length, "a rung page was served").toBeGreaterThan(0);
    for (const [idx, p] of pages.entries()) {
      const counts = perCompany(p.body, companyOf);
      expect(maxPerCompany(counts), `page ${idx + 1} keeps the cap: ${JSON.stringify([...counts])}`).toBeLessThanOrEqual(3);
    }
  }, 60000);
});
