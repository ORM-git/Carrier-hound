/**
 * #1147 owner decision (4 Dec): stable search pagination with the #892 session engine, cursor hardening, and the
 * per-company cap order pinned as is. Route-level tests run the real GET /api/jobs/search against an in-memory
 * Supabase fake (same shape as searchCompanyGroupMasking.test.ts). No DB, no network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";

const db = vi.hoisted(() => ({ tables: {} as Record<string, any[]> }));

// Timestamps compare as instants (the real database does); the shared evaluator compares strings, so both the row
// value and the filter value are normalized to one ISO form first.
const TS_LIKE = /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?/g;
const normTs = (s: string) => {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2}(?:\.\d+)?))?(Z|[+-]\d{2}(?::?\d{2})?)?$/.exec(s);
  if (!m) return s;
  const zone = !m[3] ? "Z" : m[3].length === 3 ? `${m[3]}:00` : m[3];
  const t = Date.parse(`${m[1]}T${m[2] ?? "00:00:00"}${zone}`);
  return Number.isNaN(t) ? s : new Date(t).toISOString();
};
const normRow = (r: any) => (typeof r.posted_at === "string" ? { ...r, posted_at: normTs(r.posted_at) } : r);

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    let limit: number | null = null;
    let range: [number, number] | null = null;
    let write = false;
    const orders: Array<{ col: string; asc: boolean }> = [];
    const cmp = (a: any, b: any) => (a === b ? 0 : a === null || a === undefined ? 1 : b === null || b === undefined ? -1 : a > b ? 1 : -1);
    const run = () => {
      if (write) return { data: [], error: null, count: 0 };
      let rows = (db.tables[table] || []).filter((r) => preds.every((p) => p(r)));
      for (const o of [...orders].reverse()) {
        rows = [...rows].sort((a, b) => {
          const [x, y] = [normRow(a)[o.col], normRow(b)[o.col]];
          if ((x ?? null) === null || (y ?? null) === null) return cmp(x, y); // NULLS LAST, as the route asks
          return cmp(x, y) * (o.asc ? 1 : -1);
        });
      }
      const count = rows.length;
      if (range) rows = rows.slice(range[0], range[1] + 1);
      if (limit != null) rows = rows.slice(0, limit);
      return { data: rows.map((r) => structuredClone(r)), error: null, count };
    };
    const b: any = new Proxy({}, {
      get(_t, p) {
        if (p === "then") return (res: any, rej: any) => Promise.resolve().then(run).then(res, rej);
        if (p === "maybeSingle" || p === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (p === "select") return () => b;
        if (p === "insert" || p === "update" || p === "upsert" || p === "delete") return () => { write = true; return b; };
        if (p === "eq") return (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; };
        if (p === "in") return (c: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[c])); return b; };
        if (p === "or") return (e: string) => { const ne = e.replace(TS_LIKE, (m) => normTs(m)); preds.push((r) => matchesPostgrestOr(ne, normRow(r))); return b; };
        if (p === "order") return (col: string, o?: { ascending?: boolean }) => { orders.push({ col, asc: o?.ascending !== false }); return b; };
        if (p === "range") return (f: number, t: number) => { range = [f, t]; return b; };
        if (p === "limit") return (n: number) => { limit = n; return b; };
        return () => b;
      },
    });
    return b;
  }
  const client = {
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }), getSession: async () => ({ data: { session: null }, error: null }) },
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: async () => ({ isBlocked: false }) }));
// The shared signed-in rows cache is stubbed at the module boundary so the composition is observable: how many times
// the route asks it for rows, and what it would hand back if it were asked.
const rowsCache = vi.hoisted(() => ({
  calls: 0,
  hit: null as any,
  storeCalls: 0,
  reset() { this.calls = 0; this.hit = null; this.storeCalls = 0; },
}));
vi.mock("@/lib/cache/sharedResponseCache", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/cache/sharedResponseCache")>();
  return {
    ...real,
    signedInRowsCache: async () => {
      rowsCache.calls++;
      return { hit: rowsCache.hit, store: async () => { rowsCache.storeCalls++; } };
    },
  };
});

import { GET as searchGET } from "@/app/api/jobs/search/route";
import { decodeCursor } from "@/lib/pagination/cursor";
import { capJobsPerCompany } from "@/lib/jobs/capping";
import { getFlagDefinition } from "@/lib/flags/flags";
import {
  STABLE_SEARCH_FLAG, SESSION_HEADER, cursorPostedAt, openSearchSession, rememberSearchSession, resetSearchSessionForTests,
  searchBinding, sessionSecret, sessionTokenFor,
} from "@/lib/pagination/searchSessionWire";
import { __setFeedNoCountForTests, feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
afterEach(() => __setFeedNoCountForTests(null));

const SECRET = "s".repeat(40);
const NOW = Date.now();
const iso = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const uid = (n: number) => `0000000${n}-0000-4000-8000-00000000000${n}`;
const row = (n: number, hoursAgo: number | null, extra: Record<string, unknown> = {}) => ({
  id: uid(n), title: `Engineer ${n}`, company: `Co ${n}`, company_id: `co-${n}`, location: "Remote", remote: true, is_remote: true,
  remote_scope: "worldwide", remote_eligibility: "worldwide", job_type: "full-time", category: "engineering", country: "United States",
  country_code: "US", verified: false, source_type: "greenhouse", source: "greenhouse", status: "active", is_active: true,
  role_category: "backend", top_keywords: [], posted_at: hoursAgo === null ? null : iso(hoursAgo), created_at: iso(10),
  first_seen_at: iso(10), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null, companies: null,
  ...extra,
});
const baseEnv = {
  NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", SUPABASE_URL: "https://fake.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-fake", COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890",
  __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
};
const jobs = () => db.tables.jobs;
const byN = (n: number) => jobs().find((r) => r.id === uid(n))!;

beforeEach(() => {
  Object.assign(process.env, baseEnv);
  delete process.env[STABLE_SEARCH_FLAG];
  delete process.env.FEED_SESSION_SECRET;
  db.tables = { jobs: [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row(n, n)), user_preferences: [], job_descriptions: [] };
  resetSearchSessionForTests();
});
afterEach(() => vi.resetModules());

const call = async (qs: string, headers: Record<string, string> = {}) => {
  const res = await searchGET(new Request(`http://localhost/api/jobs/search?${qs}`, { headers }));
  const text = await res.text();
  return { status: res.status, cache: res.headers.get("cache-control"), text, json: JSON.parse(text) };
};

/** Walks every page: page 1, `mutate()`, then follow nextCursor, sending the held continuation when there is one. */
async function walk(qs: string, mutate: () => void = () => {}) {
  const first = await call(qs);
  const tokens: string[] = first.json.session?.continuation ?? [];
  mutate();
  const pages = [first.json.jobs.map((j: any) => j.id)];
  let cursor = first.json.nextCursor;
  for (let i = 0; cursor && i < 20; i++) {
    const page = await call(`${qs}&cursor=${encodeURIComponent(cursor)}`, tokens[i] ? { [SESSION_HEADER]: tokens[i] } : {});
    pages.push(page.json.jobs.map((j: any) => j.id));
    cursor = page.json.nextCursor;
  }
  return { first, pages, ids: pages.flat() as string[] };
}
const ON = () => { process.env[STABLE_SEARCH_FLAG] = "true"; process.env.FEED_SESSION_SECRET = SECRET; };
const NEWEST = "sortBy=newest&pageSize=3";
const MATCH = "sortBy=match&pageSize=3";

describe("flag", () => {
  it("is registered OFF by default, strict, server-only", () => {
    expect(getFlagDefinition(STABLE_SEARCH_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });

  it("OFF (unset, '', 'TRUE', '1') with a secret and a session header: page 1 and page 2 byte-identical to no flag, no secret, no header", async () => {
    const base1 = await call(NEWEST);
    const base2 = await call(`${NEWEST}&cursor=${encodeURIComponent(base1.json.nextCursor)}`);
    for (const v of [undefined, "", "TRUE", "1"]) {
      if (v === undefined) delete process.env[STABLE_SEARCH_FLAG]; else process.env[STABLE_SEARCH_FLAG] = v;
      process.env.FEED_SESSION_SECRET = SECRET;
      const p1 = await call(NEWEST);
      const p2 = await call(`${NEWEST}&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { [SESSION_HEADER]: "fs1.anything" });
      expect([p1.status, p1.cache, p1.text]).toEqual([base1.status, base1.cache, base1.text]);
      expect([p2.status, p2.cache, p2.text]).toEqual([base2.status, base2.cache, base2.text]);
      expect(p1.json).not.toHaveProperty("session");
    }
  });

  it("OFF: the response keys are exactly today's", async () => {
    expect(Object.keys((await call(NEWEST)).json)).toEqual(
      ["jobs", "jobFunctionFilter", "totalCount", "totalCountScope", "nextCursor", "hasNextPage", "hasMore", "page", "pageSize", "isPro", "appliedEligibility"]);
  });
});

describe("session: neither skipped nor repeated", () => {
  // After page 1: job 5 (page 2) jumps to newest, job 1 (page 1) drops to second-oldest.
  const reorder = () => { byN(5).posted_at = iso(0.5); byN(1).posted_at = iso(7.5); };

  it("keyset today (OFF): job 5 is skipped and job 1 is repeated (pinned limit)", async () => {
    const { ids } = await walk(NEWEST, reorder);
    expect(ids).not.toContain(uid(5));
    expect(ids.filter((id) => id === uid(1))).toHaveLength(2);
  });

  it("session ON: every job exactly once, in page 1's frozen order", async () => {
    ON();
    const { first, pages, ids } = await walk(NEWEST, reorder);
    expect(first.cache).toBe("no-store");
    expect(first.json.session).toMatchObject({ pageCount: 3, capped: false });
    expect(first.json.session.continuation).toHaveLength(2);
    expect(pages).toEqual([[uid(1), uid(2), uid(3)], [uid(4), uid(5), uid(6)], [uid(7), uid(8)]]);
    expect(new Set(ids).size).toBe(8);
  });

  it("session ON, match sort: a job whose verified flips to true between pages is still served once", async () => {
    ON();
    const { ids } = await walk(MATCH, () => { byN(5).verified = true; });
    expect(ids.filter((id) => id === uid(5))).toHaveLength(1);
    expect(new Set(ids).size).toBe(8);
    resetSearchSessionForTests();
    delete process.env[STABLE_SEARCH_FLAG];
    db.tables.jobs = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => row(n, n));
    const keyset = await walk(MATCH, () => { byN(5).verified = true; });
    expect(keyset.ids).not.toContain(uid(5)); // today's limit, pinned
  });

  it("session pages: deactivated members drop out, a newly inserted job never enters", async () => {
    ON();
    const { ids, pages } = await walk(NEWEST, () => {
      byN(4).is_active = false;
      jobs().push(row(9, 0.1));
    });
    expect(ids).not.toContain(uid(4));
    expect(ids).not.toContain(uid(9));
    expect(pages[1]).toEqual([uid(5), uid(6)]);
  });

  it("a cursor that cannot be read does not lose the session page: the continuation holds the position", async () => {
    ON();
    const p1 = await call(NEWEST);
    reorder();
    const p2 = await call(`${NEWEST}&page=2&cursor=not-a-cursor`, { [SESSION_HEADER]: p1.json.session.continuation[0] });
    expect(p2.json.session).toEqual({ page: 2 });
    expect(p2.json.jobs.map((j: any) => j.id)).toEqual([uid(4), uid(5), uid(6)]);
  });

  it("past the page bound, a good session page is served and a bad one is refused (row 512)", async () => {
    ON();
    const token = (await call(NEWEST)).json.session.continuation[0];
    const deep = `${NEWEST}&page=101&cursor=not-a-cursor`;
    const served = await call(deep, { [SESSION_HEADER]: token });
    expect(served.status).toBe(200);
    expect(served.json.jobs.map((j: any) => j.id)).toEqual([uid(4), uid(5), uid(6)]);
    const refused = await call(deep, { [SESSION_HEADER]: `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}` });
    expect(refused.status).toBe(400);
    expect(refused.json).toEqual((await call(`${NEWEST}&page=101`)).json);
  });

  for (const [label, flag] of [["default", null], ["flag off", false]] as const) {
  it(`a session page reports {page} and keeps totalCount 0 (the client keeps page 1's total) (${label})`, async () => {
    __setFeedNoCountForTests(flag);
    ON();
    const p1 = await call(NEWEST);
    const p2 = await call(`${NEWEST}&cursor=${encodeURIComponent(p1.json.nextCursor)}`, { [SESSION_HEADER]: p1.json.session.continuation[0] });
    expect(p2.json.session).toEqual({ page: 2 });
    expect(p2.json.totalCount).toBe(feedNoCountEnabled() ? null : 0);
    expect(p2.cache).toBe("no-store");
  });
}
});

describe("session: rejected safely, falls back to today's keyset path", () => {
  it("tampered token, token from another query, and flag ON without a secret: no session key, keyset page served", async () => {
    ON();
    const p1 = await call(NEWEST);
    const tok: string = p1.json.session.continuation[0];
    const cur = encodeURIComponent(p1.json.nextCursor);
    const tampered = tok.slice(0, -2) + (tok.endsWith("AA") ? "BB" : "AA");
    for (const [qs, t] of [[`${NEWEST}&cursor=${cur}`, tampered], [`${NEWEST}&category=engineering&cursor=${cur}`, tok]] as const) {
      const r = await call(qs, { [SESSION_HEADER]: t });
      expect(r.json).not.toHaveProperty("session");
      expect(r.json.jobs.map((j: any) => j.id)).toEqual([uid(4), uid(5), uid(6)]);
    }
    delete process.env.FEED_SESSION_SECRET;
    const noSecret = await call(NEWEST);
    expect(noSecret.json).not.toHaveProperty("session");
  });
});

describe("cursor hardening (odd boundary posted_at)", () => {
  const odd = () => {
    // Page 1's boundary row (job 3) carries a Postgres-style timestamp with a space; job 0 is undated (lowest id).
    db.tables.jobs = [1, 2, 3, 4, 5].map((n) => row(n, n));
    byN(3).posted_at = iso(3).replace("T", " ").replace("Z", "+00");
    jobs().push(row(0, null));
  };

  it("OFF: the key becomes null and page 2 holds only undated rows (pinned current behaviour)", async () => {
    odd();
    const p1 = await call(NEWEST);
    expect(decodeCursor(p1.json.nextCursor)?.posted_at).toBeNull();
    const p2 = await call(`${NEWEST}&cursor=${encodeURIComponent(p1.json.nextCursor)}`);
    expect(p2.json.jobs.map((j: any) => j.id)).toEqual([uid(0)]);
  });

  it("ON (no secret needed): the key stays a timestamp and page 2 continues with the dated rows", async () => {
    odd();
    process.env[STABLE_SEARCH_FLAG] = "true";
    const p1 = await call(NEWEST);
    expect(decodeCursor(p1.json.nextCursor)?.posted_at).toBe(iso(3).replace("Z", "+00:00"));
    const p2 = await call(`${NEWEST}&cursor=${encodeURIComponent(p1.json.nextCursor)}`);
    expect(p2.json.jobs.map((j: any) => j.id)).toEqual([uid(4), uid(5), uid(0)]);
  });

  it("cursorPostedAt: rewrites only unambiguous shapes, keeps fractional digits, OFF is identity", () => {
    expect(cursorPostedAt("2026-12-01 10:00:00.123456+00", true)).toBe("2026-12-01T10:00:00.123456+00:00");
    expect(cursorPostedAt("2026-12-01T10:00:00+0530", true)).toBe("2026-12-01T10:00:00+05:30");
    expect(cursorPostedAt("2026-12-01 10:00:00", true)).toBe("2026-12-01T10:00:00Z");
    expect(cursorPostedAt("2026-12-01", true)).toBe("2026-12-01T00:00:00Z");
    expect(cursorPostedAt("2026-12-01T10:00:00Z", true)).toBe("2026-12-01T10:00:00Z");
    expect(cursorPostedAt("yesterday", true)).toBe("yesterday");
    expect(cursorPostedAt("2026-13-45 99:00:00", true)).toBe("2026-13-45 99:00:00");
    expect(cursorPostedAt(null, true)).toBeNull();
    expect(cursorPostedAt("2026-12-01 10:00:00+00", false)).toBe("2026-12-01 10:00:00+00");
  });
});

describe("per-company cap order inside a page (owner: fine as is; pinned, unchanged)", () => {
  it("capJobsPerCompany keeps the first 3 per company in place and moves the rest after the window's other rows", () => {
    const r = (id: string, company_id: string) => ({ id, company_id });
    const page = [r("a1", "A"), r("a2", "A"), r("a3", "A"), r("a4", "A"), r("b1", "B"), r("a5", "A"), r("c1", "C")];
    expect(capJobsPerCompany(page, 3, 30).map((x) => x.id)).toEqual(["a1", "a2", "a3", "b1", "c1", "a4", "a5"]);
  });
});

describe("wire helpers", () => {
  it("sessionSecret: flag strict 'true' AND a secret of >= 32 chars, else null", () => {
    expect(sessionSecret({ [STABLE_SEARCH_FLAG]: "true", S: SECRET }, "S")).toBe(SECRET);
    expect(sessionSecret({ [STABLE_SEARCH_FLAG]: "true", S: "short" }, "S")).toBeNull();
    for (const v of [undefined, "", "TRUE", "1"]) expect(sessionSecret({ [STABLE_SEARCH_FLAG]: v, S: SECRET }, "S")).toBeNull();
  });

  it("searchBinding ignores paging params and param order, and separates readers and tiers", () => {
    const a = searchBinding(new URLSearchParams("q=x&sortBy=newest&cursor=c1&page=2"), "u1", "free", 25);
    const b = searchBinding(new URLSearchParams("sortBy=newest&q=x"), "u1", "free", 25);
    expect(a).toEqual(b);
    expect(searchBinding(new URLSearchParams("q=x"), "u2", "free", 25)).not.toEqual(searchBinding(new URLSearchParams("q=x"), "u1", "free", 25));
    expect(searchBinding(new URLSearchParams("q=x"), null, "guest", 25).user).toBe("guest");
  });

  it("openSearchSession: page 1 ids first, no duplicates, null when nothing follows", async () => {
    const ids = [1, 2, 3, 4, 5].map(uid);
    const s = await openSearchSession({ page1Ids: [ids[2], ids[0]], membershipIds: ids, moreBeyondFetch: false, binding: { x: 1 }, secret: SECRET, pageSize: 2, now: NOW });
    expect(s).toMatchObject({ pageCount: 3, capped: false });
    expect(await openSearchSession({ page1Ids: ids.slice(0, 2), membershipIds: ids.slice(0, 2), moreBeyondFetch: false, binding: { x: 1 }, secret: SECRET, pageSize: 2, now: NOW })).toBeNull();
  });

  it("client: holds tokens per query, advances on a served page, drops on any other response", () => {
    const q = (s: string) => new URLSearchParams(s);
    rememberSearchSession(q("q=x&sortBy=newest"), { session: { continuation: ["t2", "t3"] } });
    expect(sessionTokenFor(q("q=x&sortBy=newest"))).toBeNull(); // page 1: no cursor, no token
    expect(sessionTokenFor(q("q=x&sortBy=newest&cursor=c"))).toBe("t2");
    expect(sessionTokenFor(q("q=y&cursor=c"))).toBeNull();
    rememberSearchSession(q("q=x&sortBy=newest&cursor=c"), { session: { page: 2 } });
    expect(sessionTokenFor(q("q=x&sortBy=newest&cursor=d"))).toBe("t3");
    rememberSearchSession(q("q=x&sortBy=newest&cursor=d"), {});
    expect(sessionTokenFor(q("q=x&sortBy=newest&cursor=d"))).toBeNull();
  });
});

// Composition with the shared caches (#1151/#1152 stack): a session token or a session page is never shared, and a
// page that drops rows in memory is never served from a cache filled by a request that did not.
//
// This used to assert that the route file contained a particular line. That pins how the code is written, not what it
// does, and it broke the moment the cache was skipped for a second reason (saved skill exclusions). It now drives the
// real handler and watches the cache module: the cached rows below carry NO `skills` column, so a request that
// consulted the cache could not apply the exclusion at all and would silently serve an excluded job.
describe("stable session x shared caches", () => {
  beforeEach(() => {
    rowsCache.reset();
    // The in-memory exclusion has its own switch (25 Dec 2026): gating the keys on the RPC's flag made a shipped
    // filter inert, because the route never calls that RPC. A cell that is about the exclusion path has to turn the
    // keys on, or `excludedSkillKeys` is empty and the route is right to consult the cache.
    process.env.CM_EXCLUDED_SKILLS_KEYS = "1";
    process.env.CM_EXCLUDED_SKILLS_RPC = "1";
  });
  afterEach(() => {
    delete process.env.CM_EXCLUDED_SKILLS_KEYS;
    delete process.env.CM_EXCLUDED_SKILLS_RPC;
  });

  it("a page with saved skill exclusions never consults the shared rows cache, so a cached row without skills cannot ignore the exclusion", async () => {
    // What the cache would hand back if it were asked: one row, no `skills` field, an id the reader has excluded.
    rowsCache.hit = {
      rows: [{ ...byN(1), id: "cached-row-without-skills" }],
      hasNextPage: false, nextCursor: null, approximateTotalCount: 1, totalCountScope: "matched",
    };
    const ex = `excludedSkills=${encodeURIComponent(JSON.stringify(["java"]))}`;
    const excluded = await call(`${NEWEST}&${ex}`);
    expect(rowsCache.calls).toBe(0);
    expect(excluded.status).toBe(200);
    expect(excluded.json.jobs.map((j: any) => j.id)).not.toContain("cached-row-without-skills");

    // Control: without an exclusion the same hit IS served, so the assertion above is about the exclusion path and
    // not about a stub that was never wired in.
    const plain = await call(NEWEST);
    expect(rowsCache.calls).toBe(1);
    expect(plain.json.jobs.map((j: any) => j.id)).toContain("cached-row-without-skills");
  });
});
