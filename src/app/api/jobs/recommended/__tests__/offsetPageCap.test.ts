// A bare page number past MAX_OFFSET_PAGE is refused by /api/jobs/recommended exactly as /api/jobs/search refuses it
// (26 Dec): same bound, same no-cursor condition, a 400 before any read. A request with a cursor it can use is unaffected.
import { afterEach, describe, it, expect, vi, beforeAll } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { encodeCursor } from "@/lib/pagination/cursor";
import { signFeedTailCursor, signRankedFeedCursor } from "@/lib/pagination/feedTailCursorSigning";

const AUTH = { Authorization: "Bearer tok-in" };

// Newest first already, so the stand-in only filters and cuts. `reads` counts every read of any table.
const db = vi.hoisted(() => ({ jobs: [] as any[], reads: 0 }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const keeps: Array<(row: any) => boolean> = [];
    let range: [number, number] = [0, Infinity];
    const run = () => {
      db.reads += 1;
      const rows = table.startsWith("jobs") ? db.jobs.filter((row) => keeps.every((keep) => keep(row))) : [];
      return { data: rows.slice(range[0], range[1] + 1), count: rows.length, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "or") return (expr: string) => (keeps.push((row) => matchesPostgrestOr(expr, row)), b);
        if (prop === "in") return (col: string, values: unknown[]) => (keeps.push((row) => values.includes(row[col])), b);
        if (prop === "range") return (first: number, last: number) => ((range = [first, last]), b);
        if (prop === "limit") return (n: number) => ((range = [0, n - 1]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (token ? { data: { user: { id: "u-in" } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let recommended: (r: Request) => Promise<Response>;
let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

const SECRET = "service-role-fake";
const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (n: number) => new Date(Date.parse("2026-12-20T00:00:00Z") - n * 60000).toISOString();
const ANCHOR = { at: at(5), id: uid(5) };
const RANKED = { off: 25, pool: "0a1b2c3d", at: at(5), id: uid(5) };
const job = (n: number) => ({
  id: uid(n), title: `Engineer ${n}`, company: `Co ${n}`, company_id: `co_${n}`, category: "engineering", location: "Austin, United States",
  country_code: "US", job_type: "full-time", remote: false, source: "greenhouse", source_type: "greenhouse", status: "active", is_active: true,
  posted_at: at(n), created_at: at(n), first_seen_at: at(n), skills: [], top_keywords: [], description: "",
});
afterEach(() => { db.jobs = []; });

const call = async (route: (r: Request) => Promise<Response>, path: string) => {
  const res = await route(new Request(`https://x.test${path}`, { headers: AUTH }));
  return { status: res.status, body: await res.json().catch(() => null) };
};

describe("the recommended route bounds a bare page number", () => {
  it("refuses page=101 with no cursor before any read, and serves page=101 with a cursor", async () => {
    // Revert-first: delete the cap in recommended/route.ts and the first expectation fails - the route reads and answers.
    const refused = await call(recommended, "/api/jobs/recommended?page=101");
    expect(refused.status).toBe(400);
    expect(refused.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(refused.body?.maxPage).toBe(100);

    // Row 512: this cursor was the text "opaque", which holds no position, so it hid an offset read. It is a real one now.
    const cursor = await signFeedTailCursor(ANCHOR, SECRET);
    const withCursor = await call(recommended, `/api/jobs/recommended?page=101&cursor=${encodeURIComponent(cursor)}`);
    expect(withCursor.status).toBe(200);
    expect(withCursor.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });
});

describe("search and recommended hold one bound", () => {
  it("both refuse the first page past the bound, both pass the last page inside it, and both name the same maxPage", async () => {
    const [recPast, searchPast] = await Promise.all([
      call(recommended, "/api/jobs/recommended?page=101"),
      call(search, "/api/jobs/search?category=engineering&page=101"),
    ]);
    expect(recPast.status).toBe(400);
    expect(searchPast.status).toBe(400);
    expect(recPast.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(searchPast.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(recPast.body?.maxPage).toBe(searchPast.body?.maxPage);

    const [recEdge, searchEdge] = await Promise.all([
      call(recommended, "/api/jobs/recommended?page=100"),
      call(search, "/api/jobs/search?category=engineering&page=100"),
    ]);
    expect(recEdge.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(searchEdge.body?.code).not.toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });
});

// Row 512: the bound asked whether a cursor was sent, not whether it could be used, so any text beside a deep page
// number went on to the deep offset read.
describe("a cursor that cannot be used does not open the bound", () => {
  const minted = async (): Promise<Record<string, string>> => ({
    "text that is not a cursor": "not-a-cursor",
    "a cursor with no signature": await signFeedTailCursor(ANCHOR, null),
    "a cursor with an edited anchor": (await signFeedTailCursor(ANCHOR, SECRET)).replace(uid(5), uid(6)),
    "a cursor of the search route": encodeCursor(ANCHOR.at, ANCHOR.id, { verified: true }),
  });

  it.each(["text that is not a cursor", "a cursor with no signature", "a cursor with an edited anchor", "a cursor of the search route"])(
    "recommended refuses %s past the bound exactly as a bare page, with no read",
    async (kind) => {
      const bare = await call(recommended, "/api/jobs/recommended?page=2500");
      db.reads = 0;
      const refused = await call(recommended, `/api/jobs/recommended?page=2500&cursor=${encodeURIComponent((await minted())[kind])}`);
      expect(refused.status).toBe(400);
      expect(refused.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
      expect(refused.body).toEqual(bare.body);
      expect(db.reads).toBe(0);
    },
  );

  it("recommended refuses a ranked cursor only where the page number would still be an offset", async () => {
    const cursor = encodeURIComponent(await signRankedFeedCursor(RANKED, SECRET));
    expect((await call(recommended, `/api/jobs/recommended?page=101&cursor=${cursor}`)).status).toBe(200);
    // sort=newest is paged by the database, which cannot use a ranked position.
    expect((await call(recommended, `/api/jobs/recommended?page=101&sort=newest&cursor=${cursor}`)).body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });

  it.each([["no cursor", ""], ["a cursor that cannot be read", "&cursor=not-a-cursor"]])("both routes give one answer to %s past the bound", async (_name, cursor) => {
    const [rec, sea] = await Promise.all([
      call(recommended, `/api/jobs/recommended?page=2500${cursor}`),
      call(search, `/api/jobs/search?page=2500${cursor}`),
    ]);
    expect([rec.status, sea.status]).toEqual([400, 400]);
    expect(rec.body?.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
    expect(rec.body?.maxPage).toBe(100);
    expect(rec.body).toEqual(sea.body);
  });

  /** Pages one at a time with the last cursor, as the jobs page does. Every page must answer 200. */
  const walk = async (extra: string, lastPage: number) => {
    db.jobs = Array.from({ length: 330 }, (_, n) => job(n));
    const pages: string[][] = [];
    for (let cursor = ""; pages.length === 0 || (cursor && pages.length < lastPage); ) {
      const page = pages.length + 1;
      const { status, body } = await call(recommended, `/api/jobs/recommended?pageSize=3&page=${page}${extra}${cursor}`);
      expect(status, `page ${page}`).toBe(200);
      pages.push(body.jobs.map((row: any) => row.id));
      cursor = body.nextCursor ? `&cursor=${encodeURIComponent(body.nextCursor)}` : "";
    }
    return pages;
  };

  it("a reader's newest-first walk on recommended goes past page 100, each job once", async () => {
    const pages = await walk("&sort=newest", 130);
    expect(pages).toHaveLength(110);
    expect(pages.flat()).toEqual(db.jobs.map((row) => row.id));
  }, 60000);

  it("a reader's walk on the ranked feed is served past page 100", async () => {
    const pages = await walk("", 105);
    expect(pages).toHaveLength(105);
    expect(pages.slice(100).every((ids) => ids.length === 3)).toBe(true);
  }, 60000);
});

// A page is a page (30 Dec 2026). The live shape this guards: a page that handed over to the tail answered with 50 rows
// for a pageSize of 25, because the ranked window and the tail append were each bounded and their sum was not. The fix is
// one line after both appends in the ranked branch - `if (paginatedJobs.length > pageSize) paginatedJobs =
// paginatedJobs.slice(0, pageSize)` (f79dc15, 29 Dec 2026) - and this cell is what stops a later assembly path adding rows
// back over the size. It passes today and it fails the day the invariant is dropped.
describe("a page is never wider than the page size", () => {
  const walk = async (corpus: any[], pageSize: number, maxPages: number) => {
    db.jobs = corpus;
    const pages: string[][] = [];
    let cursor = "";
    for (let page = 1; page <= maxPages; page++) {
      const { status, body } = await call(recommended, `/api/jobs/recommended?pageSize=${pageSize}&page=${page}${cursor}`);
      expect(status, `page ${page}`).toBe(200);
      pages.push((body.jobs || []).map((row: any) => row.id));
      cursor = body.nextCursor ? `&cursor=${encodeURIComponent(body.nextCursor)}` : "";
      if (!cursor) break;
    }
    return pages;
  };

  it("holds on a walk where every employer is distinct and on one where a single employer holds 60 of 200 rows", async () => {
    const distinct = Array.from({ length: 200 }, (_, n) => job(n));
    const bulk = Array.from({ length: 200 }, (_, n) => {
      const row: any = job(n);
      if (n < 60) { row.company = "Bulk Importer Pvt Ltd"; row.company_id = "co_bulk"; }
      return row;
    });
    for (const [name, corpus] of [["distinct", distinct], ["bulk", bulk]] as const) {
      const pages = await walk(corpus as any[], 25, 60);
      const over = pages.map((ids, i) => [i + 1, ids.length]).filter(([, n]) => (n as number) > 25);
      expect(over, `${name}: pages wider than 25 -> ${JSON.stringify(over)}`).toEqual([]);
    }
  }, 60000);
});

// A page that hands back a cursor has not ended the list (30 Dec 2026).
//
// Measured live on build 187b5868, guest, 25 pages: pages 2, 3 and 4 served 11, 16 and 22 rows, answered
// `hasNextPage: false`, and handed back a cursor that produced 16, 22 and 25 more rows. The flag is derived from "the
// page was full" plus a set of failure and rung terms, and not one of those terms is "this response minted a cursor" -
// so a short page inside the ranked order mints an `r2` cursor and says false.
//
// The harm is a stall rather than a lie: our own client follows the cursor (page.tsx:3029-3030) and only ends the list
// on no-cursor-and-false, but its refill chain loops on `hasNextPageRef.current` (page.tsx:2913), so the feed stops
// prefetching and becomes gesture-driven until a page says true again.
describe("a page that hands back a cursor never says the list ended", () => {
  it("holds across a walk where the per-company cap keeps the page short", async () => {
    db.jobs = Array.from({ length: 200 }, (_, n) => {
      const row: any = job(n);
      if (n < 60) { row.company = "Bulk Importer Pvt Ltd"; row.company_id = "co_bulk"; }
      return row;
    });
    const lies: Array<{ page: number; rows: number }> = [];
    let terminal: { page: number; rows: number; hasNextPage: unknown } | null = null;
    let cursor = "";
    for (let page = 1; page <= 60; page++) {
      const { status, body } = await call(recommended, `/api/jobs/recommended?pageSize=25&page=${page}${cursor}`);
      expect(status, `page ${page}`).toBe(200);
      const rows = (body.jobs || []) as any[];
      // One direction: a response that offers a way forward must not say the list is over.
      if (body.nextCursor && body.hasNextPage === false) lies.push({ page, rows: rows.length });
      cursor = body.nextCursor ? `&cursor=${encodeURIComponent(body.nextCursor)}` : "";
      if (!cursor) { terminal = { page, rows: rows.length, hasNextPage: body.hasNextPage }; break; }
    }
    expect(lies, `pages that handed back a cursor and said the list ended: ${JSON.stringify(lies)}`).toEqual([]);
    // The other direction, or the cell only pins half the contract: the page that mints no cursor is the end, and it
    // has to say so. The contract is an equivalence - true if and only if this response minted a cursor - not a floor.
    expect(terminal, "the walk never reached a page with no cursor").toBeTruthy();
    expect(terminal!.hasNextPage, `the terminal page ${JSON.stringify(terminal)} did not say the list had ended`).toBe(false);
  }, 60000);
});

// The feed read only `pageSize`, so `?limit=5` was ignored and served 25 rows (live, 31 Dec 2026). Search reads both.
describe("limit is the page size on the recommended route too", () => {
  const served = async (query: string) => {
    db.jobs = Array.from({ length: 60 }, (_, n) => job(n));
    const { status, body } = await call(recommended, `/api/jobs/recommended?${query}`);
    expect(status).toBe(200);
    return { rows: body.jobs.length, pageSize: body.pageSize };
  };

  it("limit=5 serves five rows, and no parameter still serves 25", async () => {
    expect(await served("limit=5")).toEqual({ rows: 5, pageSize: 5 });
    expect(await served("page=1")).toEqual({ rows: 25, pageSize: 25 });
  });

  it("an explicit pageSize wins, and limit keeps the cap of 50", async () => {
    expect((await served("pageSize=10&limit=5")).pageSize).toBe(10);
    expect((await served("limit=500")).pageSize).toBe(50);
  });
});
