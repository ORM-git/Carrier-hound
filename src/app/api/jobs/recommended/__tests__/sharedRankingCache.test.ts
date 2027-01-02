// Row 73 shared ranked-list cache wired into /api/jobs/recommended behind SHARED_RANKING_CACHE_ENABLED (default off).
// Mocked Supabase and an in-memory Redis adapter only; never a network, credential or real cache.
// The flag-off golden (fixtures/recommended-flag-off.golden.json) was produced by running the "golden" test below
// against unmodified origin/main with GOLDEN_WRITE=<path>; the branch must reproduce it byte for byte.
// Re-baselined for the five open feed rows (owner, 19 Dec 2026): openCardForFreeReader is not behind a flag, so a Free
// page 1 moves in every flag state including all-OFF and the flag-off path cannot equal main by construction. The
// regenerated golden opens every row it serves (its pages are three and five rows, both inside the five) and the sixth
// row of a longer page is still masked, which the acceptance suite pins rather than this fixture.
// Re-baselined for the served description state (score issue, 25 Dec 2026): the Free card payload gained ONE key,
// `descriptionState`, on every row - "empty" in this fixture, whose rows have no stored body. It is the same field the
// card needs to say whether a posting has no text or the text was never read, and cell 4 of cardDetailOneNumber asserts
// the row a surface serves carries it, so a byte-identical flag-off shape and a wire-visible state cannot both be true.
// Nothing else moved: the same five cases, the same rows, every other key byte-identical. Dropping the field on the
// flag-off path to keep this file green was the alternative, and it would have made the flag-off shape differ from the
// flag-on shape in the one field the fix is about.
// Re-baselined for the resume-driven score (MATCH_SCORE_VERSION 7, owner 14 Dec): its fixture readers have saved
// preferences and no parsed resume, so their matchScore is null and scoreBasis/scoreRevision follow. Nothing the cache
// itself stores or returns changed - the cache is keyed on the score revision, which is why the bump shows up here.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";
import { isCompanyMarkRead } from "./jobsReadLabel";
import { RANKING_NAMESPACE, callsIn, keysIn, setsIn } from "./redisCallLog";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: [] as string[], redis: new Map<string, string>(), redisCalls: [] as string[] }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let kind = "pool";
    let companyMark = false;
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries.push(companyMark ? "company-mark" : kind);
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
        if (prop === "select") return (cols: string) => ((companyMark = isCompanyMarkRead(cols)), b);
        if (prop === "eq") return (c: string, v: unknown) => ((kind = c === "id" ? "company-mark" : kind), preds.push((r) => r[c] === v), b);
        if (prop === "in") return (c: string, v: unknown[]) => ((kind = c === "id" ? "by-id" : kind), preds.push((r) => v.includes(r[c])), b);
        if (prop === "ilike") return (c: string, p: string) => (preds.push((r) => String(r[c] ?? "").toLowerCase().includes(p.replace(/^%|%$/g, "").toLowerCase())), b);
        if (prop === "or") return (expr: string) => (preds.push((r) => matchesPostgrestOr(expr, r)), b);
        if (prop === "order") return (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b);
        if (prop === "range") return (f: number, t: number) => ((range = [f, t]), b);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: run().data?.[0] ?? null, error: null });
        return () => b;
      },
    });
    return b;
  }
  const users: Record<string, string> = { "tok-free": "u1", "tok-free-2": "u2" };
  const client = {
    auth: { getUser: async (t: string) => (users[t] ? { data: { user: { id: users[t], email: `${users[t]}@example.com`, user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
// In-memory adapter standing in for the env-gated Upstash/no-op adapter; records every call.
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    get: async (k: string) => (state.redisCalls.push(`get ${k}`), state.redis.get(k) ?? null),
    set: async (k: string, v: string) => (state.redisCalls.push(`set ${k}`), state.redis.set(k, v), true),
    del: async () => true, incr: async () => null, isEnabled: () => true,
  }),
}));

// The ranked-list cache's own keys. Scoped rather than "no Redis call at all": the route reads the platform kill
// switch through the same adapter now, under its own key (cm:flags:overrides:v1), which is a separate contract. What
// these tests assert is that the RANKING cache makes no call with the flag off - a ranking key here still fails them.
const rankingCalls = () => callsIn(state.redisCalls, RANKING_NAMESPACE);

const NOW = new Date("2026-12-01T09:00:00.000Z");
const job = (id: string, title: string, country: string, daysAgo: number, o: Record<string, unknown> = {}) => ({
  id, title, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  location: country === "IN" ? "Bengaluru, India" : "Austin, TX", country_code: country, country, salary_min: 100000, salary_max: 120000, currency: "USD",
  salary_period: "year", salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(NOW.getTime() - daysAgo * 864e5).toISOString(), created_at: new Date(NOW.getTime() - daysAgo * 864e5).toISOString(), ...o,
});
const JOBS = [
  job("a", "Frontend Developer", "IN", 1), job("b", "Senior Frontend Engineer", "IN", 2), job("c", "React Developer", "IN", 3),
  job("d", "Frontend Developer", "US", 1), job("e", "Account Executive", "IN", 1, { category: "sales" }), job("f", "UI Developer", "IN", 9, { remote: true, remote_scope: "worldwide" }),
];

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "", token: string | null = "tok-free") => {
  const res = await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
  return { status: res.status, body: await res.json() };
};
const FLAGS = ["SHARED_RANKING_CACHE_ENABLED", "RANKING_POOL_VERSION", "TIER_CONTINUATION_ENABLED", "CONTINUATION_POOL_ENABLED"];

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
}, 30000);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const f of FLAGS) delete process.env[f];
  // Owner, 14 Dec: the cache is no longer bypassed while the ladder is on - the stored value carries each row's tier
  // and relaxations, so a hit replays the widened page instead of collapsing every row to the broader tier. Tests that
  // want the ladder keep it off by default here and turn it on explicitly.
  process.env.TIER_CONTINUATION_ENABLED = "false";
  state.jobQueries = []; state.redis.clear(); state.redisCalls = [];
  state.tables = {
    jobs: JOBS, jobs_public: JOBS, subscriptions: [],
    user_preferences: ["u1", "u2"].map((user_id) => ({ user_id, roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] })),
  };
});
afterEach(() => { vi.useRealTimers(); __setFeedNoCountForTests(null); });
afterAll(() => { for (const f of FLAGS) delete process.env[f]; });

// Fixed requests whose flag-off bodies are pinned by the golden file.
const GOLDEN_CASES: Array<[string, string, string | null]> = [
  ["free page 1", "pageSize=3", "tok-free"], ["free page 2", "pageSize=3&page=2", "tok-free"], ["guest", "pageSize=10&country_code=all", null],
  ["free filtered", "pageSize=10&country_code=IN&datePosted=7d", "tok-free"], ["free remote only", "pageSize=10&remoteOnly=true", "tok-free"],
];

describe("golden: flag-off output equals current main", () => {
  it("every golden case is byte-identical to the main-generated golden", async () => {
    // The golden was generated on main before FEED_NO_COUNT existed, so the flag (on by default since #1627) is pinned
    // off for this comparison. The default is pinned by feedNoCountParity.test.ts.
    __setFeedNoCountForTests(false);
    const out: Record<string, unknown> = {};
    for (const [name, qs, token] of GOLDEN_CASES) out[name] = (await call(qs, token)).body;
    const text = JSON.stringify(out, null, 1);
    if (process.env.GOLDEN_WRITE) { writeFileSync(process.env.GOLDEN_WRITE, text); return; }
    // hasNextPage and nextCursor are stripped from both sides: the paging contract (every path carries hasNextPage as
    // a boolean) is newer than this golden and is asserted below instead of being re-baselined into it. appliedEligibility
    // (#2181) is stripped for the same reason: a per-request report of what the eligibility filter removed, not part of
    // the body this golden pins. pageCompleteness (row 591, 2 Jan 2027) is the same kind of field - a per-request report
    // on a short page, absent on a full one - so it is stripped here and asserted where a short page is a fixture fact
    // (cheapReadNames.test.ts), rather than re-baselining the golden this file exists to hold still.
    const withoutPaging = (v: any): any =>
      Array.isArray(v) ? v.map(withoutPaging)
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).filter(([k]) => k !== "hasNextPage" && k !== "nextCursor" && k !== "referenceInstant" && k !== "appliedEligibility" && k !== "pageCompleteness").map(([k, x]) => [k, withoutPaging(x)]))
        : v;
    const g = JSON.parse(readFileSync(join(__dirname, "fixtures", "recommended-flag-off.golden.json"), "utf8"));
    expect(JSON.stringify(withoutPaging(out), null, 1)).toBe(JSON.stringify(withoutPaging(g), null, 1));
    for (const [name] of GOLDEN_CASES) expect(typeof (out[name] as any).hasNextPage, name).toBe("boolean");
    // Ranking keys only: the flag read is a different key and a different contract (see rankingCalls).
    expect(rankingCalls()).toEqual([]);
  });
});

describe("flag off and partial configuration never touch the cache", () => {
  it.each([
    ["unset", {}], ["unset with a pool version", { RANKING_POOL_VERSION: "wave-1" }], ["false", { SHARED_RANKING_CACHE_ENABLED: "false", RANKING_POOL_VERSION: "wave-1" }], ["TRUE (exact 'true' only)", { SHARED_RANKING_CACHE_ENABLED: "TRUE", RANKING_POOL_VERSION: "wave-1" }],
    ["on without pool version", { SHARED_RANKING_CACHE_ENABLED: "true" }], ["on with the continuation pool flag on", { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1", CONTINUATION_POOL_ENABLED: "true" }],
  ])("%s: no cache call, one pool query per request", async (_, env) => {
    Object.assign(process.env, env);
    const first = await call("pageSize=3");
    await call("pageSize=3");
    // Ranking keys only: the flag read is a different key and a different contract (see rankingCalls).
    expect(rankingCalls()).toEqual([]);
    expect(state.jobQueries.filter((q) => q === "pool").length).toBeGreaterThanOrEqual(2);
    expect(first.status).toBe(200);
  });
  it("guests are never cached, even with the flag on", async () => {
    Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" });
    await call("pageSize=3", null);
    // Ranking keys only: the flag read is a different key and a different contract (see rankingCalls).
    expect(rankingCalls()).toEqual([]);
  });
});

describe("flag on: #978 contract behavior", () => {
  beforeEach(() => Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" }));

  it("miss writes a #978 ranked-list value; a hit serves the same response without the pool query", async () => {
    const miss = await call("pageSize=3");
    const [setCall] = setsIn(state.redisCalls, RANKING_NAMESPACE);
    // The key now ends with the ranking shape's version: a rung, label, pill or score-revision change misses.
    expect(setCall).toMatch(new RegExp("^set cc:v1:ranking:u-u1:p-[^:]+:pv-[0-9a-f]+:pool-wave-1:sr-" + MATCH_SCORE_VERSION + "\\.f:aud-free:cfg-[0-9a-f]{1,8}$"));
    const stored = JSON.parse(state.redis.get(setCall.slice(4))!);
    expect(stored).toMatchObject({ contractVersion: "shared-cache-contract-v1", ttlSeconds: 300, scoredAt: NOW.toISOString(), revisions: { poolVersion: "wave-1", scoreRevision: MATCH_SCORE_VERSION + ".f", salaryAudience: "free" } });
    // The stored ranked list is the whole pool, and the page is its first slice. The response no longer carries a
    // total to compare against (FEED_NO_COUNT answers null), so the rows are asserted directly.
    expect(miss.body.totalCount).toBeNull();
    expect(stored.jobIds.slice(0, miss.body.jobs.length)).toEqual(miss.body.jobs.map((j: any) => j.id));
    expect(new Set(stored.jobIds).size).toBe(stored.jobIds.length);
    state.jobQueries = [];
    const hit = await call("pageSize=3");
    // Owner, 16 Dec: a hit reads the cached list by id, then the open card's own mark by id. Neither is a pool query.
    expect(state.jobQueries).toEqual(["by-id", "company-mark"]);
    expect(state.jobQueries.filter((q: string) => q === "pool"), "a hit must not touch the pool").toEqual([]);
    expect(hit.body).toEqual(miss.body);
    const hit2 = await call("pageSize=3&page=2");
    state.redis.clear();
    expect(hit2.body).toEqual((await call("pageSize=3&page=2")).body);
  });

  it("filter order does not change the key; a changed filter, user or pool version does", async () => {
    await call("pageSize=3&datePosted=7d&remoteOnly=false");
    await call("remoteOnly=false&pageSize=3&datePosted=7d");
    const keys = () => keysIn(state.redisCalls, RANKING_NAMESPACE);
    expect(keys()).toHaveLength(1);
    await call("pageSize=3&datePosted=30d");
    await call("pageSize=3", "tok-free-2");
    process.env.RANKING_POOL_VERSION = "wave-2";
    await call("pageSize=3");
    expect(keys()).toHaveLength(4);
  });

  it("an expired, foreign or mismatched stored value is a miss, never served", async () => {
    await call("pageSize=3");
    // The ranking key, named: the store also holds the feed's prepool entries now, and "the first key" picked one of
    // those, so the cell corrupted a cache it was not about and passed a hit where it meant to prove a miss (23 Dec).
    const key = Array.from(state.redis.keys()).find((k) => k.includes(RANKING_NAMESPACE))!;
    const good = JSON.parse(state.redis.get(key)!);
    for (const bad of [{ ...good, scoredAt: "2026-12-01T08:50:00.000Z" }, { ...good, contractVersion: "shared-cache-contract-v0" }, { ...good, revisions: { ...good.revisions, poolVersion: "wave-0" } }, "not json"]) {
      state.redis.set(key, typeof bad === "string" ? bad : JSON.stringify(bad));
      state.jobQueries = [];
      await call("pageSize=3");
      expect(state.jobQueries).toContain("pool");
    }
  });
});

describe("the ladder still bypasses the cache, and the reason is pinned", () => {
  beforeEach(() => Object.assign(process.env, {
    SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1", TIER_CONTINUATION_ENABLED: "true",
  }));

  // Owner, 14 Dec: lifting this bypass was tried and measured. With the ladder on, a hit served 3 rows where the
  // computed page served 5, with a different nextCursor, a `relaxed` line the computed page did not carry, and a
  // totalCount of 4 against 5 (flagMatrix M6). The stored id list cannot reproduce the ladder's page composition, so a
  // hit was a different page rather than a copy of the same one. The value now carries each row's tier and
  // relaxations, which is the prerequisite for lifting this later - but only a change that also replays the
  // composition may do so, and this test is what stops someone lifting it on the provenance alone.
  it("never reads or writes the cache while the ladder is on", async () => {
    await call("pageSize=10&datePosted=7d");
    await call("pageSize=10&datePosted=7d");
    expect(callsIn(state.redisCalls, RANKING_NAMESPACE)).toEqual([]);
    expect(state.jobQueries.filter((q) => q === "pool").length).toBeGreaterThanOrEqual(2);
  });

  it("a ladder change still moves the key, so a stale entry can never be served once the bypass is lifted", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "false";
    await call("pageSize=3");
    const setCall = setsIn(state.redisCalls, RANKING_NAMESPACE)[0]!;
    const stored = JSON.parse(state.redis.get(setCall.slice(4))!);
    expect(stored.revisions.ladderConfigVersion).toMatch(/^[0-9a-f]{1,8}$/);
    expect(setCall).toContain(`cfg-${stored.revisions.ladderConfigVersion}`);
  });
});

describe("negative control: no network primitive in the changed module (AST)", () => {
  it("route.ts calls no fetch/XMLHttpRequest/WebSocket and imports no http client", async () => {
    const ts = await import("typescript");
    const file = join(__dirname, "..", "route.ts");
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const hits: string[] = [];
    const visit = (n: import("typescript").Node) => {
      if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ts.isIdentifier(n.expression) && ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].includes(n.expression.text)) hits.push(n.expression.text);
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^(node:)?(http|https|net|tls|dgram)$|^(axios|node-fetch|undici|ioredis|redis|@upstash\/.*)$/.test(n.moduleSpecifier.text)) hits.push(n.moduleSpecifier.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(hits).toEqual([]);
  });
});

describe("negative control: the one deliberate network call is pinned, not tolerated (#4090 follow-up)", () => {
  it("route.ts warms the connection exactly once, at module scope, and names nothing else", async () => {
    // The control above says "no network primitive in this module", and it still passes - the warm is a call to
    // serviceHandler, not a fetch. But the rule that mattered was "this route does no I/O", and it now permits one
    // deliberate HEAD. A rule that merely tolerates a warm cannot catch a second one, a warm from inside a handler, or a
    // warm that grew an argument. So this pins the exact one: a single zero-argument call, at module scope.
    const ts = await import("typescript");
    const file = join(__dirname, "..", "route.ts");
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    const warms: Array<{ insideFunction: boolean; args: number; name: string }> = [];
    const visit = (n: import("typescript").Node, insideFunction: boolean) => {
      const nowInside =
        insideFunction ||
        ts.isFunctionDeclaration(n) ||
        ts.isFunctionExpression(n) ||
        ts.isArrowFunction(n) ||
        ts.isMethodDeclaration(n) ||
        ts.isConstructorDeclaration(n);
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && /warm/i.test(n.expression.text)) {
        warms.push({ insideFunction: nowInside, args: n.arguments.length, name: n.expression.text });
      }
      ts.forEachChild(n, (child) => visit(child, nowInside));
    };
    visit(sf, false);
    expect(warms.map((w) => w.name)).toEqual(["warmSupabaseConnection"]);
    expect(warms[0].insideFunction, "the warm is at module scope, not per request").toBe(false);
    expect(warms[0].args, "the warm takes no argument, so it cannot name another table or another client").toBe(0);
  });
});

describe("a zero-row answer is never stored and never served", () => {
  beforeEach(() => Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-1" }));
  const rankedSets = () => setsIn(state.redisCalls, RANKING_NAMESPACE);

  it("no empty answer writes a ranked-list entry, whatever shape empties it", async () => {
    for (const qs of ["pageSize=3&country_code=ZZ", "pageSize=3&country_code=ZZ&page=2", "pageSize=3&country_code=ZZ&remoteOnly=true"]) {
      state.redisCalls = [];
      const empty = await call(qs);
      expect(empty.status, qs).toBe(200);
      expect(empty.body.jobs, qs).toEqual([]);
      // A zero-row answer is far more often a transient than a settled result, and storing it hands every request
      // with this key an empty feed for the entry's whole life. The pool edge cache already refuses length 0; this
      // was the one cache that stored it. The underfill rule blocks some of these shapes today, which is why the
      // guard is written as its own condition rather than left to depend on that rule.
      expect(rankedSets(), qs).toEqual([]);
    }
  });

  // The shapes above all carry explicit filters, and an explicit filter is what turns the underfill rule on
  // (continuationPoolActive reduces to explicitFilters && matchedCount < pageSize), so the rule - not the write guard -
  // is what refused to store them. Drop the filters and the rule never runs: a healthy empty answer for a reader with
  // no filters reaches the write with underfillFilled false, which is the case the guard exists for.
  it("an empty pool with no explicit filter is still not stored", async () => {
    state.tables.jobs = [];
    state.tables.jobs_public = [];
    state.redisCalls = [];
    const empty = await call("pageSize=3");
    expect(empty.status).toBe(200);
    expect(empty.body.jobs).toEqual([]);
    expect(rankedSets()).toEqual([]);
  });

  it("an empty entry already under the request's key is a miss, so the request serves its rows", async () => {
    const first = await call("pageSize=3");
    expect(first.body.jobs.length).toBeGreaterThan(0);
    const key = rankedSets()[0].slice(4);
    const stored = JSON.parse(state.redis.get(key)!);
    expect(stored.jobIds.length).toBeGreaterThan(0);
    // An entry written before the write-side guard existed: the right key, the right revisions, a value the contract
    // accepts in every shape check (`[].every(str)` is vacuously true, and provenance is one entry per id at zero),
    // fresh, and truthy. Every cachedIds branch downstream would treat it as a hit: pool skipped, empty page, for the
    // entry's whole life. Only the length test makes it a miss.
    state.redis.set(key, JSON.stringify({ ...stored, jobIds: [], provenance: [] }));
    state.jobQueries = [];
    const second = await call("pageSize=3");
    expect(state.jobQueries).toContain("pool");
    expect(second.body.jobs.map((j: any) => j.id)).toEqual(first.body.jobs.map((j: any) => j.id));
  });
});
