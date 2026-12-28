import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { encodeCursor, decodeCursor, keysetAfterFilter } from "@/lib/pagination/cursor";

// Row 70: the match sort is verified desc (NULL first on DESC), then posted_at desc NULLS LAST, then id desc.
// The keyset cursor must follow the same order, so walking pages yields every row exactly once, in order.
// The fake below implements the ordering (incl. NULL placement) and the PostgREST or=/and=/or( ) keyset grammar.

const state = vi.hoisted(() => ({
  users: {} as Record<string, any>,
  tables: {} as Record<string, any[]>,
}));

type Term = (r: any) => boolean;
function parseOr(expr: string): Term {
  const split = (s: string) => {
    const out: string[] = []; let depth = 0, cur = "";
    for (const ch of s) {
      if (ch === "(") depth++; if (ch === ")") depth--;
      if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };
  const term = (t: string): Term => {
    const g = /^(and|or)\((.*)\)$/.exec(t);
    if (g) { const parts = split(g[2]).map(term); return g[1] === "and" ? (r) => parts.every((p) => p(r)) : (r) => parts.some((p) => p(r)); }
    const m = /^([a-z_]+)\.(eq|lt|is)\.(.*)$/.exec(t)!;
    const [, col, op, val] = m;
    return (r) => {
      const v = r[col];
      if (op === "is") return val === "null" ? v === null || v === undefined : String(v) === val;
      if (v === null || v === undefined) return false; // SQL: NULL never satisfies eq/lt
      if (op === "eq") return String(v) === val;
      return String(v) < val;
    };
  };
  const parts = split(expr).map(term);
  return (r) => parts.some((p) => p(r));
}

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    let lim: number | null = null;
    let rng: [number, number] | null = null;
    const ors: Term[] = [];
    const orders: Array<{ col: string; asc: boolean; nullsFirst: boolean }> = [];
    const filters: Array<[string, unknown]> = [];
    const run = () => {
      let data = (state.tables[table] || []).filter((r) => filters.every(([c, v]) => r[c] === v) && ors.every((o) => o(r)));
      const total = data.length;
      data = [...data].sort((a, b) => {
        for (const { col, asc, nullsFirst } of orders) {
          const x = a[col] ?? null, y = b[col] ?? null;
          if (x === y) continue;
          if (x === null) return nullsFirst ? -1 : 1;
          if (y === null) return nullsFirst ? 1 : -1;
          const c = x < y ? -1 : 1;
          return asc ? c : -c;
        }
        return 0;
      });
      if (rng !== null) data = data.slice(rng[0], rng[1] + 1);
      else if (lim !== null) data = data.slice(0, lim);
      return { data, count: total, error: null };
    };
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve(run()).then(res, rej);
        if (prop === "eq") return (c: string, v: unknown) => (filters.push([c, v]), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean; nullsFirst?: boolean }) => {
          const asc = o?.ascending !== false;
          // Postgres default: NULLS LAST for ASC, NULLS FIRST for DESC, unless nullsFirst is given.
          orders.push({ col, asc, nullsFirst: o?.nullsFirst !== undefined ? o.nullsFirst : !asc });
          return b;
        };
        if (prop === "or") return (expr: string) => { if (/(^|,)(posted_at\.(lt|is)\.|and\(posted_at\.|verified\.|and\(verified)/.test(expr)) ors.push(parseOr(expr)); return b; };
        if (prop === "range") return (from: number, to: number) => ((rng = [from, to]), b);
        if (prop === "limit") return (n: number) => ((lim = n), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async (token: string) => (state.users[token] ? { data: { user: state.users[token] }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const T0 = Date.parse("2026-06-01T00:00:00.000Z");
const iso = (k: number) => new Date(T0 - k * 60000).toISOString();
const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
const mk = (i: number, verified: boolean | null, k: number | null, country = "US") => ({
  id: uid(i), title: `Engineer ${i}`, company: `Co ${i}`, location: country === "IN" ? "Bengaluru, India" : "Austin, United States",
  category: "engineering", remote: false, remote_scope: null, remote_eligibility: null, country_code: country, job_type: "full-time",
  verified, posted_at: k === null ? null : iso(k), created_at: iso(k ?? 999), apply_url: "", description: "", skills: [], top_keywords: [],
  company_id: `co_${i}`, status: "active", is_active: true, companies: { name: `Co ${i}`, logo_url: null },
});

// Mixed set: verified null/false/true, shared posted_at (ties broken by id), and NULL posted_at in every verified class.
function dataset() {
  const rows: any[] = [];
  const vs: Array<boolean | null> = [true, false, null];
  let i = 1;
  for (let n = 0; n < 36; n++) {
    const v = vs[n % 3];
    const k = n % 9 === 0 ? null : Math.floor(n / 2); // pairs share a timestamp, some NULL
    rows.push(mk(i++, v, k, n % 2 === 0 ? "IN" : "US"));
  }
  return rows;
}
const rank = (v: boolean | null) => (v === null ? 0 : v ? 1 : 2);
const expectedMatch = (rows: any[]) => [...rows].sort((a, b) => {
  if (rank(a.verified) !== rank(b.verified)) return rank(a.verified) - rank(b.verified);
  if (a.posted_at !== b.posted_at) { if (a.posted_at === null) return 1; if (b.posted_at === null) return -1; return a.posted_at < b.posted_at ? 1 : -1; }
  return a.id < b.id ? 1 : -1;
}).map((r) => r.id);

// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so these walks are signed in. The reader's
// row turns eligibility filtering off, so the set under test is every row - the invariant (each row once, in cursor
// order) is what these assert and it is unchanged.
// Owner, 13 Dec 15:04 ("login jaroori he"): the feed requires a session, so a call that used to be a guest is now
// signed in. It also asks for eligibility=off, because these walks assert the invariant over EVERY row - each row
// once, in cursor order - and a signed-in reader's default eligibility filter would narrow the set. Calls that
// already named a token are the suite's own eligibility cases and are untouched.
const req = (qs: string, token?: string) =>
  token
    ? new Request(`http://localhost/api/jobs/search?${qs}`, { headers: { Authorization: `Bearer ${token}` } })
    : new Request(`http://localhost/api/jobs/search?${qs}&eligibility=off`, { headers: { Authorization: "Bearer tok-in" } });
let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789", __CAREERMONKE_LEGACY_RATE_LIMIT: "true" });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);
beforeEach(() => {
  const rows = dataset();
  state.users = { "tok-in": { id: "u_in", email: "in@example.com", user_metadata: {} } };
  state.tables = { jobs: rows, jobs_public: rows, user_preferences: [{ user_id: "u_in", locations: ["India"], eligibility_filter: true, salary_currency: null }], subscriptions: [] };
});

async function walk(base: string, token?: string, maxPages = 200) {
  const ids: string[] = []; let cursor: string | null = null; let pages = 0;
  do {
    const qs: string = base + (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
    const j: any = await (await search(req(qs, token))).json();
    for (const r of j.jobs) ids.push(r.id);
    cursor = j.hasNextPage ? j.nextCursor : null;
    if (j.hasNextPage) expect(cursor).toBeTruthy();
  } while (cursor && ++pages < maxPages);
  expect(pages).toBeLessThan(maxPages);
  return ids;
}

describe("cursor encode/decode", () => {
  it("round-trips verified true/false/null and keeps legacy 2-part cursors decodable", () => {
    for (const v of [true, false, null]) {
      expect(decodeCursor(encodeCursor(iso(1), uid(1), { verified: v }))).toEqual({ posted_at: iso(1), id: uid(1), verified: v });
    }
    expect(decodeCursor(encodeCursor(iso(1), uid(1)))).toEqual({ posted_at: iso(1), id: uid(1) });
    expect(decodeCursor(encodeCursor(null, uid(1), { verified: null }))).toEqual({ posted_at: null, id: uid(1), verified: null });
  });
});

describe("match-sort pagination walks every row exactly once in query order", () => {
  for (const size of [1, 3, 7, 25]) {
    it(`guest, pageSize ${size}`, async () => {
      const ids = await walk(`pageSize=${size}`);
      expect(ids).toEqual(expectedMatch(state.tables.jobs));
    });
  }
  for (const size of [1, 3, 7]) {
    it(`India eligibility filter, pageSize ${size}`, async () => {
      const ids = await walk(`pageSize=${size}`, "tok-in");
      const eligible = state.tables.jobs.filter((r) => r.country_code === "IN");
      expect(ids).toEqual(expectedMatch(eligible));
    });
  }
  it("sortBy=newest keeps the 2-part cursor and walks posted_at desc NULLS LAST, id desc", async () => {
    const ids = await walk("pageSize=5&sortBy=newest");
    const exp = [...state.tables.jobs].sort((a, b) => (a.posted_at === b.posted_at ? (a.id < b.id ? 1 : -1) : a.posted_at === null ? 1 : b.posted_at === null ? -1 : a.posted_at < b.posted_at ? 1 : -1)).map((r) => r.id);
    expect(ids).toEqual(exp);
    const first: any = await (await search(req("pageSize=5&sortBy=newest"))).json();
    expect(JSON.parse(Buffer.from(first.nextCursor, "base64url").toString())).toHaveLength(2);
  });
  it("page > 1 without cursor honours .range() and serves the next page's rows", async () => {
    const exp = [...state.tables.jobs].sort((a, b) => (a.posted_at === b.posted_at ? (a.id < b.id ? 1 : -1) : a.posted_at === null ? 1 : b.posted_at === null ? -1 : a.posted_at < b.posted_at ? 1 : -1)).map((r) => r.id);
    const page1: any = await (await search(req("page=1&pageSize=5&sortBy=newest"))).json();
    const page2: any = await (await search(req("page=2&pageSize=5&sortBy=newest"))).json();
    const p1Ids = page1.jobs.map((r: any) => r.id);
    const p2Ids = page2.jobs.map((r: any) => r.id);
    expect(p1Ids).toEqual(exp.slice(0, 5));
    expect(p2Ids).toEqual(exp.slice(5, 10));
    expect(p2Ids.every((id: string) => !p1Ids.includes(id))).toBe(true);
  });
});

describe("old (2-part) cursors", () => {
  it("still continue without error under the match sort (legacy predicate)", async () => {
    const legacy = encodeCursor(iso(3), uid(7));
    const res = await search(req(`pageSize=5&cursor=${encodeURIComponent(legacy)}`));
    expect(res.status).toBe(200);
    const j: any = await res.json();
    expect(j.jobs.length).toBeGreaterThan(0);
    for (const r of j.jobs) expect(String(r.postedAt) <= iso(3)).toBe(true);
  });
  it("a malformed verified part is rejected like any bad cursor (treated as no cursor)", async () => {
    const bad = Buffer.from(JSON.stringify([iso(3), uid(7), "yes"])).toString("base64url");
    expect(decodeCursor(bad)).toBeNull();
  });
});

// Row 420: an unreadable cursor counted as a cursor and held no position, so the reader got page one again. It now goes
// on from the page number in the same request, as /api/jobs/recommended does.
describe("a cursor that was sent and cannot be read", () => {
  const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const ask = async (qs: string, token?: string) => {
    const res = await search(req(`pageSize=5&${qs}`, token));
    const body: any = await res.json();
    return { status: res.status, body, ids: (body.jobs ?? []).map((r: any) => r.id) as string[] };
  };
  const all = () => expectedMatch(state.tables.jobs);

  it.each([
    ["text that is not a cursor", "not-a-cursor"],
    ["a cursor cut short", encodeCursor(iso(3), uid(7), { verified: true }).slice(0, -8)],
    ["an id that is not an id", encoded([iso(3), "7"])],
    ["a date that is not a date", encoded(["yesterday", uid(7)])],
    ["a verified part that is neither", encoded([iso(3), uid(7), "yes"])],
    ["only spaces", "  "],
  ])("%s: page 2 gets page 2's rows, with no error", async (_name, cursor) => {
    const { status, body, ids } = await ask(`page=2&cursor=${encodeURIComponent(cursor)}`);
    expect(status).toBe(200);
    expect(ids).toEqual(all().slice(5, 10));
    expect(body.error).toBeUndefined();
    expect(body.code).toBeUndefined();
  });

  it.each([["newest first", "&sortBy=newest", undefined], ["the reader's country only", "", "tok-in"]])("the same with %s", async (_name, extra, token) => {
    const bad = await ask(`page=2&cursor=not-a-cursor${extra}`, token);
    expect(bad.ids).toEqual((await ask(`page=2${extra}`, token)).ids);
    expect(bad.ids).not.toEqual((await ask(`page=1${extra}`, token)).ids);
    expect(bad.ids).toHaveLength(5);
  });

  it("hands back a cursor that reaches every row left, each one once", async () => {
    const first = await ask("page=2&cursor=not-a-cursor");
    const ids = [...first.ids];
    for (let next = first.body.nextCursor, page = 3; next; page += 1) {
      const step = await ask(`page=${page}&cursor=${encodeURIComponent(next)}`);
      ids.push(...step.ids);
      next = step.body.hasNextPage ? step.body.nextCursor : null;
    }
    expect(ids).toEqual(all().slice(5));
  });

  // Row 512: 200 until then. The page number would be a deep offset read, so the bound holds here as for a bare page.
  it("past the page bound it is refused like a bare page number", async () => {
    const { status, body } = await ask("page=101&cursor=not-a-cursor");
    expect(status).toBe(400);
    expect(body.code).toBe("OFFSET_PAGE_OUT_OF_RANGE");
  });

  it("with no page number there is no position to go on from, so it is page one", async () => {
    expect((await ask("cursor=not-a-cursor")).ids).toEqual(all().slice(0, 5));
  });
});

describe("a reader's walk past page 100 (row 512)", () => {
  it.each(["", "&sortBy=newest"])("serves every row once, one page number and one cursor at a time (%j)", async (sort) => {
    state.tables.jobs = Array.from({ length: 330 }, (_, n) => mk(n + 1, [true, false, null][n % 3], n));
    const seen: string[] = [];
    let cursor = "";
    let page = 0;
    do {
      page += 1;
      const res = await search(req(`pageSize=3&page=${page}${sort}${cursor}`));
      expect(res.status, `page ${page}`).toBe(200);
      const body: any = await res.json();
      seen.push(...body.jobs.map((r: any) => r.id));
      cursor = body.hasNextPage && body.nextCursor ? `&cursor=${encodeURIComponent(body.nextCursor)}` : "";
    } while (cursor && page < 130);
    expect(page).toBeGreaterThan(105);
    expect(seen).toHaveLength(330);
    expect(new Set(seen).size).toBe(330);
  }, 60000);
});

describe("what row 420 does not change", () => {
  const ask = async (qs: string) => {
    const res = await search(req(`pageSize=5&${qs}`));
    return { status: res.status, body: (await res.json()) as any };
  };

  it("a readable cursor wins over the page number", async () => {
    const second = (await ask("page=2")).body;
    const { status, body } = await ask(`page=2&cursor=${encodeURIComponent(second.nextCursor)}`);
    expect(status).toBe(200);
    expect(body.jobs.map((r: any) => r.id)).toEqual(expectedMatch(state.tables.jobs).slice(10, 15));
  });

  it.each(["", "cursor="])("no cursor still serves page one (%j)", async (none) => {
    const { status, body } = await ask(none);
    expect(status).toBe(200);
    expect(body.jobs.map((r: any) => r.id)).toEqual(expectedMatch(state.tables.jobs).slice(0, 5));
  });
});

describe("page boundary lands inside NULL-posted_at groups (null-cursor branch)", () => {
  // 2 verified-NULL, 1 true, 3 false rows; every posted_at is NULL so every cursor after page 1 is a null-posted_at cursor.
  const fixture = () => [
    mk(1, null, null), mk(2, null, null), mk(3, true, null), mk(4, false, null), mk(5, false, null), mk(6, false, null),
  ];
  for (const size of [1, 2, 3, 5]) {
    it(`all-NULL posted_at, pageSize ${size}: every row once, in id-desc order within each verified class`, async () => {
      const rows = fixture();
      state.tables.jobs = rows; state.tables.jobs_public = rows;
      const ids = await walk(`pageSize=${size}`);
      expect(ids).toEqual(expectedMatch(rows));
      expect(new Set(ids).size).toBe(6);
    });
  }
  it("mixed: boundary inside the verified-NULL group with one dated and NULL-dated rows", async () => {
    const rows = [mk(1, null, 5), mk(2, null, null), mk(3, null, null), mk(4, true, null), mk(5, false, null), mk(6, false, 2), mk(7, false, null)];
    state.tables.jobs = rows; state.tables.jobs_public = rows;
    for (const size of [1, 2, 3, 5]) expect(await walk(`pageSize=${size}`)).toEqual(expectedMatch(rows));
  });
  it("null-posted_at cursor predicate only returns rows with smaller id in the same class", () => {
    expect(keysetAfterFilter({ posted_at: null, id: uid(5), verified: false })).toBe(`and(verified.eq.false,or(and(posted_at.is.null,id.lt.${uid(5)})))`);
    expect(keysetAfterFilter({ posted_at: null, id: uid(2), verified: null })).toBe(`verified.eq.true,verified.eq.false,and(verified.is.null,or(and(posted_at.is.null,id.lt.${uid(2)})))`);
    expect(keysetAfterFilter({ posted_at: null, id: uid(2) })).toBe(`and(posted_at.is.null,id.lt.${uid(2)})`);
  });
});

describe("the tail continues the walk without re-serving a row", () => {
  // Restated contract (owner, 13 Dec: the list does not end). The walks above are the STRICT contract: the page is a
  // slice of one ordered set, and the walk yields exactly that set. A page that continues past the filters into the
  // tail is a different shape, and "the tail adds rows" and "the tail re-serves rows" look identical inside a
  // page-by-page assertion - both make the served count exceed the strict set. So the two claims are asserted
  // separately here: the strict rows come first in cursor order, and no row appears twice anywhere in the walk.
  it("a short strict page continues into the tail, and the walk serves every row exactly once", async () => {
    // `remoteOnly` is the filter to use: it is applied in the query (eq remote=true), so this fake honours it, and it
    // is not a relaxation rung - so the page cannot be filled by a rung and has to continue into the tail.
    const rows = Array.from({ length: 30 }, (_, n) => ({
      ...mk(n + 1, true, n + 1, "IN"),
      remote: n < 6,
      remote_scope: n < 6 ? "worldwide" : "onsite",
    }));
    state.tables.jobs = rows;
    state.tables.jobs_public = rows;
    const ids = await walk("pageSize=10&sortBy=newest&remoteOnly=true");
    // The strict half: the six remote rows, in cursor order, before anything the tail added.
    const strict = rows.filter((r) => r.remote)
      .sort((a, b) => {
        if (a.posted_at === b.posted_at) return a.id < b.id ? 1 : -1;
        if (a.posted_at === null) return 1;
        if (b.posted_at === null) return -1;
        return a.posted_at < b.posted_at ? 1 : -1;
      })
      .map((r) => r.id);
    expect(ids.slice(0, strict.length)).toEqual(strict);
    // ...and the whole walk is each row once: not "40 rows over a 36-row corpus".
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(rows.length);
  });
});

// ---- A relaxed (place-widened) page, walked by cursor (22 Dec) ------------------------------------------------
//
// Measured live on build 16aaeba904f8 / 17c12e6c, `location=Kohima&pageSize=25`, guest: page 1 served 21 rows
// descending and then four rows dated 18:18, 17:13, 17:08 and 17:50 after one dated 17:06; its cursor decoded to
// [17:06:59, 5e6f3b66, null, 1]; hop 2 served page 1 again, row for row; four hops served 100 rows, 75 unique. The
// unfiltered walk was clean, so it was the relaxed path - the one that reaches the ladder - and not cursors at large.
//
// Two defects sat behind it. The page was in date order (the location filter makes the shape "unindexed", so the
// route takes the date-order query and puts verified rows first inside the window), but its cursor said
// `verified: null`, which reads as "the anchor row's verified is NULL" - the null arm of keysetAfterFilter admits
// every row, so the anchor was dropped and the walk restarted. And the page was re-ranked by company AFTER the
// cursor was minted, so the served page was not the order the cursor described.
describe("a relaxed page is one ordered set, and its cursor describes it", () => {
  const country = "IN";
  // 80 rows, distinct companies except two pairs, so a page-local company ranking has something to move.
  const relaxedRows = (anchorVerified: boolean | null = true) => {
    const rows: any[] = [];
    for (let n = 1; n <= 80; n++) {
      const row = mk(n, n % 2 === 0 ? true : false, n, country);
      row.location = "Bengaluru, India";
      // One employer holds six of the newest rows, so the guest rule (at most 3 per company on page 1) has to move
      // three of them down the page - the shape that makes the display order differ from the sort order.
      row.company_id = n <= 6 ? "co_big" : n === 30 ? "co_1" : n === 55 ? "co_2" : `co_${n}`;
      rows.push(row);
    }
    // The anchor the walk stops on: its own verified flag must not change the window the next hop serves.
    rows[24] = { ...rows[24], verified: anchorVerified };
    return rows;
  };
  const qs = (extra: string) => `pageSize=25&location=Kohima&${extra}`;
  const monotonic = (jobs: any[]) => {
    for (let i = 1; i < jobs.length; i++) {
      const prev = String(jobs[i - 1].postedAt ?? "");
      const cur = String(jobs[i].postedAt ?? "");
      if (cur > prev) return false;
    }
    return true;
  };

  beforeEach(() => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    process.env.SEARCH_SKIP_VERIFIED_FIRST_ENABLED = "true";
    const rows = relaxedRows();
    state.tables = { ...state.tables, jobs: rows, jobs_public: rows };
  });
  afterEach(() => {
    delete process.env.TIER_CONTINUATION_ENABLED;
    delete process.env.SEARCH_SKIP_VERIFIED_FIRST_ENABLED;
  });

  it("page 1 keeps the guest cap, and its cursor is the row the SORT ends on, in date order", async () => {
    const j: any = await (await search(req(qs("")))).json();
    expect(j.jobs).toHaveLength(25);
    // The guest cap re-ranks the page, so the display order is not the sort order (the next cell proves the cursor
    // does not follow the display). The cap's own rule is pinned by the caps suite, which this change must not touch.
    // The rows came from the ladder, so the page is labelled as such...
    expect(j.jobs.every((r: any) => r.tierProvenance?.tier === 1)).toBe(true);
    // ...and the display order is NOT the sort order (that is the cap doing its job), yet the cursor is the row the
    // sort ends on: the oldest row the page served, which is where the next hop must continue.
    const sortLast = [...j.jobs].sort((a: any, b: any) =>
      String(a.postedAt).localeCompare(String(b.postedAt)) || String(a.id).localeCompare(String(b.id)))[0];
    const decoded = decodeCursor(j.nextCursor)!;
    expect(decoded.id).toBe(sortLast.id);
    expect(decoded.posted_at).toBe(sortLast.postedAt);
    // The anchor's real verified value is NOT in the cursor: this page was minted in date order, and saying
    // `verified: null` here is what made the next hop read the anchor as a NULL-verified row and drop it.
    expect(decoded.verified).toBeUndefined();
    expect(decoded.dateOrder).toBe(true);
    expect(decoded.rung).toBe(1);
    expect(JSON.parse(Buffer.from(j.nextCursor, "base64url").toString())).toEqual([String(sortLast.postedAt), sortLast.id, "date", 1]);
  });

  it("the cursor follows the sort order, not the display order", async () => {
    // The case that broke the walk: the last row DISPLAYED is not the last row by the sort key, because the cap moved
    // it. A cursor taken from the array's last element describes the display, and the next hop then re-serves rows.
    const j: any = await (await search(req(qs("")))).json();
    const displayedLast = j.jobs[j.jobs.length - 1];
    const sortLast = [...j.jobs].sort((a: any, b: any) =>
      String(a.postedAt).localeCompare(String(b.postedAt)) || String(a.id).localeCompare(String(b.id)))[0];
    expect(displayedLast.id).not.toBe(sortLast.id);
    expect(decodeCursor(j.nextCursor)!.id).toBe(sortLast.id);
    // And the next hop starts below the anchor: no row of page 1 comes back.
    const next: any = await (await search(req(qs(`cursor=${encodeURIComponent(j.nextCursor)}`)))).json();
    const page1Ids = new Set(j.jobs.map((r: any) => r.id));
    for (const r of next.jobs) expect(page1Ids.has(r.id)).toBe(false);
  });

  it("when the display order is the sort order, the cursor is the last row served, as before", async () => {
    // No employer repeats on this page, so the cap moves nothing and the ordinary case is unchanged.
    const rows = Array.from({ length: 40 }, (_, n) => {
      const row = mk(n + 1, n % 2 === 0 ? true : false, n + 1, country);
      row.location = "Bengaluru, India";
      return row;
    });
    state.tables = { ...state.tables, jobs: rows, jobs_public: rows };
    const j: any = await (await search(req(qs("")))).json();
    expect(j.jobs).toHaveLength(25);
    expect(monotonic(j.jobs)).toBe(true);
    const decoded = decodeCursor(j.nextCursor)!;
    expect(decoded.id).toBe(j.jobs[24].id);
    expect(decoded.posted_at).toBe(String(j.jobs[24].postedAt));
  });

  it("three hops serve 75 rows, none twice - asserted on ids", async () => {
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let hop = 0; hop < 3; hop++) {
      const j: any = await (await search(req(qs(cursor ? `cursor=${encodeURIComponent(cursor)}` : "")))).json();
      expect(j.jobs).toHaveLength(25);
      ids.push(...j.jobs.map((r: any) => r.id));
      cursor = j.hasNextPage ? j.nextCursor : null;
      expect(cursor).toBeTruthy();
    }
    expect(ids).toHaveLength(75);
    expect(new Set(ids).size).toBe(75);
  });

  it("the anchor's own verified value does not decide the window the next hop serves", async () => {
    // The A/B that looked like the cause and was only the lever: the same anchor, minted by a date-ordered page,
    // must continue at the same place whether the anchor row is verified or not.
    const walk = async () => {
      const j: any = await (await search(req(qs("")))).json();
      const next: any = await (await search(req(qs(`cursor=${encodeURIComponent(j.nextCursor)}`)))).json();
      return next.jobs.map((r: any) => r.id);
    };
    const anchorVerified = relaxedRows(true);
    state.tables = { ...state.tables, jobs: anchorVerified, jobs_public: anchorVerified };
    const withVerified = await walk();
    const anchorUnverified = relaxedRows(false);
    state.tables = { ...state.tables, jobs: anchorUnverified, jobs_public: anchorUnverified };
    const withUnverified = await walk();
    expect(withVerified).toEqual(withUnverified);
    // And neither hop re-serves a row from page 1.
    const page1: any = await (await search(req(qs("")))).json();
    const page1Ids = new Set(page1.jobs.map((r: any) => r.id));
    for (const id of withVerified) expect(page1Ids.has(id)).toBe(false);
  });

  it("the default feed is unchanged: six unfiltered hops serve 150 rows, none twice", async () => {
    const rows = Array.from({ length: 160 }, (_, n) => mk(n + 1, n % 3 === 0 ? true : false, n + 1, country));
    state.tables = { ...state.tables, jobs: rows, jobs_public: rows };
    const ids: string[] = [];
    let cursor: string | null = null;
    for (let hop = 0; hop < 6; hop++) {
      const j: any = await (await search(req(`pageSize=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`))).json();
      expect(j.jobs).toHaveLength(25);
      ids.push(...j.jobs.map((r: any) => r.id));
      cursor = j.hasNextPage ? j.nextCursor : null;
      expect(cursor).toBeTruthy();
    }
    expect(ids).toHaveLength(150);
    expect(new Set(ids).size).toBe(150);
  });
});
