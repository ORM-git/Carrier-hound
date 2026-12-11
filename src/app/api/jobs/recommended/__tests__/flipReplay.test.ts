// Offline replays of the owner flip-verification checklists in docs/proposed/owner_decision_pack.md.
// Each test is named after a checklist step ("995.2", "1000.3", "1001.1") and asserts that step's documented
// expected result. Mocked Supabase + in-memory Redis only; no network, credential, flag change or real database.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { decodeSnapshot, UNDECIDED_POLICY, CONTRACT_VERSION as SNAPSHOT_CONTRACT } from "@/lib/checklist/rankedSnapshotLifecycle";

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: [] as string[], redis: new Map<string, string>(), redisCalls: [] as string[] }));

vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const preds: Array<(r: any) => boolean> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let range: [number, number] | null = null;
    let kind = "pool";
    const run = () => {
      if (table.startsWith("jobs")) state.jobQueries.push(kind);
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
        if (prop === "eq") return (c: string, v: unknown) => (preds.push((r) => r[c] === v), b);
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
  const client = {
    auth: { getUser: async (t: string) => (t === "tok-free" ? { data: { user: { id: "u1", email: "u1@example.com", user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    get: async (k: string) => (state.redisCalls.push(`get ${k}`), state.redis.get(k) ?? null),
    set: async (k: string, v: string) => (state.redisCalls.push(`set ${k}`), state.redis.set(k, v), true),
    del: async () => true, incr: async () => null, isEnabled: () => true,
  }),
}));

const NOW = new Date("2026-12-01T09:00:00.000Z");
const job = (id: string, title: string, country: string, o: Record<string, unknown> = {}) => ({
  id, title, company: `Co ${id}`, company_id: `co_${id}`, category: "engineering", remote: false, remote_scope: "onsite", job_type: "full-time",
  location: country === "IN" ? "Bengaluru, India" : "Austin, TX", country_code: country, country, salary_min: 100000, salary_max: 120000, currency: "USD",
  salary_period: "year", salary_text: "$100k - $120k", source_type: "direct", source: "direct", status: "active", is_active: true,
  posted_at: new Date(NOW.getTime() - 2 * 864e5).toISOString(), created_at: new Date(NOW.getTime() - 2 * 864e5).toISOString(), ...o,
});
// Strict: frontend in India (with an unknown-requirements twin). Widened (9 Dec, reading B): sales in India at the
// role tier; the on-site US row never widens in (other countries is worldwide/open remote only).
const JOBS = [
  job("t0-known", "Frontend Developer", "IN"),
  job("t0-unknown", "Frontend Developer", "IN", { job_type: null, salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null, remote_scope: null, remote_eligibility: null }),
  job("t1-us-frontend", "Frontend Developer", "US"),
  job("t2-in-sales", "Account Executive", "IN", { category: "sales" }),
];
const FLAGS = ["TIER_CONTINUATION_ENABLED", "SHARED_RANKING_CACHE_ENABLED", "RANKING_POOL_VERSION"];
const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted|broadened/i;

let GET: (r: Request) => Promise<Response>;
const call = async (qs = "pageSize=50") => (await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: { Authorization: "Bearer tok-free" } }))).json();
const ids = (b: any) => b.jobs.map((j: any) => j.id);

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
  state.jobQueries = []; state.redis.clear(); state.redisCalls = [];
  state.tables = {
    jobs: JOBS, jobs_public: JOBS, subscriptions: [],
    user_preferences: [{ user_id: "u1", roles: ["Frontend Developer"], experience_level: null, remote_preference: null, locations: ["India"], employment_types: [], categories: ["engineering"] }],
  };
});
afterEach(() => { vi.useRealTimers(); for (const f of FLAGS) delete process.env[f]; });

describe("#995 tier continuation (TIER_CONTINUATION_ENABLED)", () => {
  it("995.1 baseline (no widening flag): the strict pool, then the corpus below the last match", async () => {
    const b = await call();
    // The two strict matches lead; the continuation pool is unconditional, so the list continues past them instead
    // of ending at the last match (the on-site US row is in the corpus, not a tier-widened row).
    expect(ids(b).slice(0, 2).sort()).toEqual(["t0-known", "t0-unknown"]);
    // The relaxed continuation keeps the saved country (India), so the on-site US row stays out; the in-India sales
    // row that the relevance gate held back is what follows the matches.
    expect(ids(b)).toEqual(expect.arrayContaining(["t0-known", "t0-unknown", "t2-in-sales"]));
    expect(b.totalCount).toBeNull(); // no count is requested anywhere on the feed
    for (const j of b.jobs) expect(j).not.toHaveProperty("tierProvenance");
  });
  it("995.2 flag on: widened jobs appear after the strict pool, each with tierProvenance", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const b = await call();
    expect(b.totalCount).toBeNull();
    expect(b.jobs.slice(0, 3).map((j: any) => [j.id, j.tierProvenance.tier, j.tierProvenance.relaxations])).toEqual([
      [b.jobs[0].id, 0, []], [b.jobs[1].id, 0, []], ["t2-in-sales", 1, ["role"]],
    ]);
  });
  it("995.3 flag on: no end-of-results message or flag anywhere in the response", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    expect(JSON.stringify(await call())).not.toMatch(END);
    expect(JSON.stringify(await call("pageSize=50&page=9"))).not.toMatch(END);
  });
  it("995.4 flag on: the unknown-requirements job is shown, unlabeled, with its twin's score", async () => {
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const b = await call();
    const known = b.jobs.find((j: any) => j.id === "t0-known"), unknown = b.jobs.find((j: any) => j.id === "t0-unknown");
    expect(unknown.matchScore).toBe(known.matchScore);
    expect(Object.keys(unknown).filter((k) => !(k in known))).toEqual([]);
  });
  it("995.5 identical jobs keep identical scores and revisions with the flag on and off", async () => {
    const off = await call();
    process.env.TIER_CONTINUATION_ENABLED = "true";
    const on = await call();
    for (const j of off.jobs) {
      const twin = on.jobs.find((x: any) => x.id === j.id);
      expect([twin.matchScore, twin.scoreRevision]).toEqual([j.matchScore, j.scoreRevision]);
    }
  });
  it("995.6 flip back (unset): output equals the 995.1 baseline byte for byte", async () => {
    const before = JSON.stringify(await call());
    process.env.TIER_CONTINUATION_ENABLED = "true";
    await call();
    delete process.env.TIER_CONTINUATION_ENABLED;
    expect(JSON.stringify(await call())).toBe(before);
  });
  // The shared ranked-list cache is unreachable from the feed now: its own guard needs !dbPaging && !dbTail, and
  // with db paging and the corpus tail unconditional one of those always holds. The replays below pin that it is
  // bypassed rather than silently serving a matched id order that no longer describes the page.
});

describe("#1000 shared ranked-list cache (SHARED_RANKING_CACHE_ENABLED + RANKING_POOL_VERSION)", () => {
  it("1000.1 flag on without RANKING_POOL_VERSION: zero cache reads or writes", async () => {
    process.env.SHARED_RANKING_CACHE_ENABLED = "true";
    await call(); await call();
    expect(state.redisCalls).toEqual([]);
  });
  it("1000.2 with a pool version: the feed is never served from it (no write, the pool runs again)", async () => {
    Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-42" });
    const first = await call();
    expect(state.redisCalls.filter((c) => c.startsWith("set ")).length).toBe(0);
    state.jobQueries = [];
    const second = await call();
    expect(state.jobQueries).toContain("pool");
    expect(second).toEqual(first);
  });
  it("1000.3 bumping RANKING_POOL_VERSION changes nothing: no key is ever written", async () => {
    Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-42" });
    await call();
    process.env.RANKING_POOL_VERSION = "wave-43";
    state.jobQueries = [];
    await call();
    expect(state.jobQueries).toContain("pool");
    expect(state.redisCalls.filter((c) => c.startsWith("set "))).toEqual([]);
  });
  it("1000.4 flip back (unset): no cache calls and the flag-off body", async () => {
    const off = JSON.stringify(await call());
    Object.assign(process.env, { SHARED_RANKING_CACHE_ENABLED: "true", RANKING_POOL_VERSION: "wave-42" });
    await call();
    for (const f of FLAGS) delete process.env[f];
    state.redisCalls = [];
    expect(JSON.stringify(await call())).toBe(off);
    expect(state.redisCalls).toEqual([]);
  });
});

describe("#1001 snapshotGaps policy slot (no flag)", () => {
  const snap = {
    contractVersion: SNAPSHOT_CONTRACT, snapshotId: "s1", rowCount: 1, builtAt: "2026-12-01T09:00:00Z",
    key: { userId: "u1", profileVersion: "pv1", filterSignature: "f", poolVersion: "wave-42", scoreRevision: "1.f", salaryAudience: "free" },
    jobs: [{ canonicalJobId: "t0-known", score: 55, scoreRevision: "1.f" }], sourceWindow: { from: "2026-11-01T00:00:00Z", to: "2026-12-01T08:00:00Z" },
  };
  it("1001.1 the owner-settled id decodes present; undecided still decodes present", () => {
    expect(decodeSnapshot(JSON.stringify({ ...snap, continuationPolicy: { slot: "row71_tier_continuation", status: "decided", decidedBy: "owner-2026-12-01-row49-row50" } })).state).toBe("present");
    expect(decodeSnapshot(JSON.stringify({ ...snap, continuationPolicy: UNDECIDED_POLICY })).state).toBe("present");
  });
  it("1001.2 any other policy id decodes unknown", () => {
    for (const id of ["owner-2026-12-02-row49-row50", "fixture", ""])
      expect(decodeSnapshot(JSON.stringify({ ...snap, continuationPolicy: { slot: "row71_tier_continuation", status: "decided", decidedBy: id } })).state).toBe("unknown");
  });
});

describe("negative control: no network primitive in the new files (AST)", () => {
  it("this replay file makes no network call and imports no http client", async () => {
    const ts = await import("typescript");
    const file = join(__dirname, "flipReplay.test.ts");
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

describe("the decision pack and these replays stay in sync", () => {
  const doc = readFileSync(join(__dirname, "../../../../../../docs/proposed/owner_decision_pack.md"), "utf8");
  const self = readFileSync(join(__dirname, "flipReplay.test.ts"), "utf8");
  it("every replay id cited in the checklists is a test here, and the ledger lists all 86 rows", () => {
    const cited = Array.from(doc.matchAll(/\| (99[5]\.\d|100[01]\.\d) \|/g), (m) => m[1]);
    expect(cited.length).toBe(12);
    for (const id of cited) expect(self).toContain(`it("${id} `);
    expect(Array.from(doc.matchAll(/^\| (\d\d) \| /gm)).map((m) => m[1])).toEqual(Array.from({ length: 86 }, (_, i) => String(i + 1).padStart(2, "0")));
    expect(doc).toMatch(/agent estimate/);
  });
});
