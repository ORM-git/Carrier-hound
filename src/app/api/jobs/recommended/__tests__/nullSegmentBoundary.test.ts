// The signed-in feed's dated walk and its null-posted segment are two segments, and the handover between them was
// conditional on a SHORT page. Owner, 24 Dec 2026: when the dated rows run out exactly on a page boundary, the probe
// row finds nothing, dbHasNext is false, and the route answered `{}` with no cursor - so the list ended and every
// null-posted row was stranded. With pageSize 25 that is roughly one filter combination in twenty-five, and it is
// silent: the list simply stops, with no error and no empty page to explain it.
//
// This walks the real route (mocked Supabase only) and asserts the whole set is reachable: the dated rows AND the
// null-posted rows, by id set, with the count the server itself matched.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]> }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      data.sort((a, b) => {
        for (const o of orders) {
          if (a[o.col] === b[o.col]) continue;
          // nullsFirst:false - a null sorts last, which is the list order this route asks for.
          if (a[o.col] == null) return 1;
          if (b[o.col] == null) return -1;
          return (a[o.col] > b[o.col] ? 1 : -1) * (o.asc ? 1 : -1);
        }
        return 0;
      });
      if (range) data = data.slice(range[0], range[1] + 1);
      if (process.env.WALK_DEBUG) console.log('Q', table, '| orders', JSON.stringify(orders), '| range', JSON.stringify(range), '| preds', preds.length, '| rows', data.length);
      return { data, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => (preds.push((r) => v.includes(r[c])), b);
        if (prop === "is") return (c: string, v: unknown) => (preds.push((r) => (r[c] ?? null) === v), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const DAY = 864e5;
const base = Date.now() - 5 * DAY;
const job = (id: string, o: Record<string, unknown>) => ({
  id, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  title: "Frontend Developer", location: "Bengaluru, India", country_code: "IN", country: "IN",
  salary_min: 100000, salary_max: 120000, currency: "USD", salary_period: "year", salary_text: "$100k - $120k",
  source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(base).toISOString(), created_at: new Date(base).toISOString(), ...o,
});

let GET: (r: Request) => Promise<Response>;
const call = async (qs: string, token: string | null = "tok-free") => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};

type PageShape = { ids: string[]; hasNextPage: boolean; hasCursor: boolean };

/** Walk the list the way the page does: follow nextCursor until the answer carries none. */
async function walk(pageSize: number, stopOn: "cursor" | "hasNextPage" = "cursor") {
  const seen: string[] = [];
  const pages: number[] = [];
  const shapes: PageShape[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 12; i += 1) {
    const qs = `category=engineering&pageSize=${pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const { status, body } = await call(qs);
    expect(status, `page ${i + 1} status`).toBe(200);
    const ids = (body.jobs || []).map((j: any) => j.id);
    if (process.env.WALK_DEBUG) console.log('PAGE', i + 1, 'ids', ids.join(','), '| hasNext', body.hasNextPage, '| cursor', String(body.nextCursor).slice(0, 24));
    pages.push(ids.length);
    seen.push(...ids);
    cursor = body.nextCursor ?? null;
    shapes.push({ ids, hasNextPage: body.hasNextPage === true, hasCursor: Boolean(cursor) });
    // The client's own rule: it stops when the flag says there is no next page, whatever the cursor says.
    if (stopOn === "hasNextPage" ? !shapes[shapes.length - 1].hasNextPage : !cursor) break;
  }
  return { seen, pages, shapes };
}

const DATED = Array.from({ length: 20 }, (_, i) => job(`00000000-0000-4000-8000-${String(9001 + i).padStart(12, "0")}`, { posted_at: new Date(base + i * 1000).toISOString() }));
const NULLS = [job("00000000-0000-4000-8000-000000009901", { posted_at: null }), job("00000000-0000-4000-8000-000000009902", { posted_at: null })];
const ALL = [...DATED, ...NULLS].map((j) => j.id).sort();

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    RECOMMENDED_FILTERED_DB_PAGING: "1",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);

beforeEach(() => {
  process.env.RECOMMENDED_FILTERED_DB_PAGING = "1";
  process.env.TIER_CONTINUATION_ENABLED = "false";
  const jobs = [...DATED, ...NULLS];
  state.tables = { jobs, jobs_public: jobs, subscriptions: [], user_preferences: [] };
});
afterEach(() => { delete process.env.TIER_CONTINUATION_ENABLED; });
afterAll(() => { delete process.env.RECOMMENDED_FILTERED_DB_PAGING; });

describe("the dated walk handing over to the null-posted segment", () => {
  it("reaches the null-posted rows when the dated rows end exactly on a page boundary", async () => {
    // 20 dated rows, pageSize 10: the dated walk runs out exactly at the boundary, which is the hole.
    const { seen, pages } = await walk(10);
    expect(pages.slice(0, 2)).toEqual([10, 10]);
    // Red on the code before the fix: the walk stopped at 20 and both null rows were unreachable.
    expect(seen.filter((id) => id.endsWith("9901") || id.endsWith("9902")).sort()).toEqual(["00000000-0000-4000-8000-000000009901", "00000000-0000-4000-8000-000000009902"]);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual(ALL);
  });

  it("reports a next page whenever it hands back a cursor, and none when it does not", async () => {
    // Both directions of the contradiction, on the same walk. The dated page that ends hands back the null-segment
    // head, so it must promise a next page; the page that exhausts the null segment carries no cursor and must not.
    const { shapes } = await walk(10);
    for (const [i, shape] of shapes.entries()) {
      expect(shape.hasNextPage, `page ${i + 1} flag agrees with its cursor`).toBe(shape.hasCursor);
    }
    const last = shapes[shapes.length - 1];
    expect(last.hasCursor).toBe(false);
    expect(last.hasNextPage).toBe(false);
    expect(shapes.some((shape) => shape.hasCursor && shape.hasNextPage)).toBe(true);
  });

  it("reaches every row on a walk that stops when hasNextPage is false, the way the client walks", async () => {
    // The symptom, not the server's ability: the client's look-ahead is gated on res.hasNextPage (page.tsx:2422), so
    // a walk that obeys the flag is the one a reader actually gets. Before the fix this stopped at 20 of 22.
    const { seen, shapes } = await walk(10, "hasNextPage");
    expect(seen.filter((id) => id.endsWith("9901") || id.endsWith("9902")).sort()).toEqual([
      "00000000-0000-4000-8000-000000009901",
      "00000000-0000-4000-8000-000000009902",
    ]);
    expect([...seen].sort()).toEqual(ALL);
    expect(new Set(seen).size).toBe(seen.length);
    expect(shapes[shapes.length - 1].hasNextPage).toBe(false);
  });

  it("still reaches them when the dated rows end short of a page boundary", async () => {
    // The path that already worked: 20 dated rows with pageSize 15 ends on a 5-row page, which handed over to the
    // null segment. It must keep working, and the total must not change.
    const { seen } = await walk(15);
    expect([...seen].sort()).toEqual(ALL);
    expect(new Set(seen).size).toBe(seen.length);
  });
});
