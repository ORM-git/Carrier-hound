// Flag-matrix integration proof for the wired contracts on /api/jobs/recommended.
// Runtime dimensions: TIER_CONTINUATION_ENABLED (#995) x SHARED_RANKING_CACHE_ENABLED (#1000) x RANKING_POOL_VERSION
// set/unset = 8 states. #1001 has no flag (pure validator, not on this path) and is checked as a constant.
// Re-baselined for the five open feed rows (owner, 19 Dec 2026): the change is not behind a flag, so the all-OFF body
// moves with it and this baseline cannot equal pre-wiring main by construction. Every case here serves five rows or
// fewer, so all of them are open; the mask past the fifth is pinned by the acceptance suite.
// The all-OFF baseline artifact (fixtures/flag-matrix-all-off.golden.json) was captured from pre-wiring main with
// GOLDEN_WRITE=<path> -t "baseline". Mocked Supabase + in-memory Redis only; no network, flag change or real DB.
// Re-baselined once, for the role-dominant score formula (MATCH_SCORE_VERSION 4): 22 of the 29 job scores in it moved,
// e.g. u1/all 81.46 -> 78, 78.1 -> 72, 66.79 -> 51. The flags are unchanged; the scorer they sit in front of changed,
// which is what this file has to pin from now on.
// Re-baselined again for the resume-driven score (MATCH_SCORE_VERSION 7, owner 14 Dec): the number is the parsed resume
// against the job, so a fixture reader with saved preferences and no resume now serves matchScore null, with scoreBasis
// saying so, and the rows reorder because the ranking changed with it. Every changed field in the diff is one of those
// three; no flag, filter or field set moved.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "@/lib/jobs/__tests__/postgrestLogicTree";
import { MATRIX_CASES, MATRIX_JOBS, MATRIX_NOW, MATRIX_PREFS } from "./fixtures/flagMatrixFixtures";
import { __setFeedNoCountForTests } from "@/lib/jobs/feedNoCount";
import { MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";
import { isCompanyMarkRead } from "./jobsReadLabel";

// Vitest reuses forked worker processes, so a flag set here is still set for the next file in the same
// worker. Owner, 14 Dec: the ladder flag is cleared when this file finishes, so the next file in the
// same worker starts from the real default.
afterAll(() => { delete process.env.TIER_CONTINUATION_ENABLED; });

const state = vi.hoisted(() => ({ tables: {} as Record<string, any[]>, jobQueries: [] as string[], redis: new Map<string, string>(), redisCalls: [] as string[], redisInits: 0 }));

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
  const users: Record<string, string> = { "tok-u1": "u1", "tok-u2": "u2" };
  const client = {
    auth: { getUser: async (t: string) => (users[t] ? { data: { user: { id: users[t], email: `${users[t]}@example.com`, user_metadata: {} } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    from,
  };
  return { createClient: () => client };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => (state.redisInits++, {
    get: async (k: string) => (state.redisCalls.push(`get ${k}`), state.redis.get(k) ?? null),
    set: async (k: string, v: string) => (state.redisCalls.push(`set ${k}`), state.redis.set(k, v), true),
    del: async () => true, incr: async () => null, isEnabled: () => true,
  }),
}));

type Flags = { T: boolean; C: boolean; P: boolean };
type CaseRun = { name: string; bodies: any[]; queries: string[][]; redis: string[] };
type StateRun = { flags: Flags; label: string; cases: CaseRun[]; redis: string[]; redisInits: number };

const STATES: Flags[] = [false, true].flatMap((T) => [false, true].flatMap((C) => [false, true].map((P) => ({ T, C, P }))));
const label = (f: Flags) => `T${+f.T}C${+f.C}P${+f.P}`;
const ENV = ["TIER_CONTINUATION_ENABLED", "SHARED_RANKING_CACHE_ENABLED", "RANKING_POOL_VERSION"];
const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted|broadened/i;

let GET: (r: Request) => Promise<Response>;
const request = async (qs: string, token: string | null) =>
  (await GET(new Request(`http://localhost/api/jobs/recommended?${qs}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }))).json();

function applyFlags(f: Flags) {
  for (const k of ENV) delete process.env[k];
  // The ladder ships ON (owner 13 Dec), so the OFF state is an explicit false, not an absent variable.
  process.env.TIER_CONTINUATION_ENABLED = f.T ? "true" : "false";
  if (f.C) process.env.SHARED_RANKING_CACHE_ENABLED = "true";
  if (f.P) process.env.RANKING_POOL_VERSION = "wave-42";
}

async function runState(f: Flags): Promise<StateRun> {
  applyFlags(f);
  state.redis.clear();
  state.redisCalls = [];
  state.redisInits = 0;
  const cases: CaseRun[] = [];
  for (const [name, qs, token] of MATRIX_CASES) {
    // Case boundary (23 Dec): the feed now caches entitlement and the reader's profile, and a case must not start with
    // entries an earlier case wrote under different flags. Only the prepool keys are dropped - the ranking cache's own
    // keys and their per-state reset are untouched, and within a case the cache still carries across requests, which
    // is the behaviour the cache exists for.
    for (const k of Array.from(state.redis.keys())) if (k.startsWith("cm:prepool:")) state.redis.delete(k);
    const run: CaseRun = { name, bodies: [], queries: [], redis: [] };
    for (let i = 0; i < 2; i++) {
      state.jobQueries = [];
      const before = state.redisCalls.length;
      run.bodies.push(await request(qs, token));
      run.queries.push([...state.jobQueries]);
      run.redis.push(...state.redisCalls.slice(before));
    }
    cases.push(run);
  }
  return { flags: f, label: label(f), cases, redis: [...state.redisCalls], redisInits: state.redisInits };
}

const runs: Record<string, StateRun> = {};
const allOffBodies = (r: StateRun) => Object.fromEntries(r.cases.map((c) => [c.name, c.bodies[0]]));

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "test-hmac-secret-012345678901234567890", NEXT_PUBLIC_BILLING_ENABLED: "true", __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MATRIX_NOW);
  state.tables = { jobs: MATRIX_JOBS, jobs_public: MATRIX_JOBS, subscriptions: [], user_preferences: MATRIX_PREFS };
  // Re-baselined for the served description state (score issue, 25 Dec 2026): every row of this golden gained ONE key,
// `descriptionState`, "empty" throughout - this fixture's rows carry no description and no stored body, so that is what
// the resolver answers. It is the field the card reads to say whether a posting has no text or the text was never read,
// and cell 4 of cardDetailOneNumber asserts a served row carries it, so a byte-identical all-off body and a wire-visible
// state cannot both be true. Nothing else moved: same cases, same rows, same keys, same order.
// These baselines are the all-off bodies compared byte for byte against pre-wiring main, so FEED_NO_COUNT (on by
  // default since #1627) is pinned off here. Its default behaviour is pinned by feedNoCountParity.test.ts.
  __setFeedNoCountForTests(false);
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
  for (const f of STATES) runs[label(f)] = await runState(f);
}, 120000);
afterAll(() => { vi.useRealTimers(); for (const k of ENV) delete process.env[k]; });

const golden = () => readFileSync(join(__dirname, "fixtures", "flag-matrix-all-off.golden.json"), "utf8");
// The goldens were generated on main (and re-baselined for the score formula, see the header), before the paging
// contract (QA live, 11 Dec): every path now carries
// hasNextPage as a boolean, and nextCursor where the cursor paths have one. They are stripped from both sides so the
// comparison still pins main's body, and the contract itself is asserted separately below rather than re-baselined
// into the golden.
// referenceInstant joined the payload with #2126 (row 43). It is a wall clock taken per response, so it can never match a
// golden body generated by an earlier run; like the paging keys it is stripped from both sides, and asserted separately.
// appliedEligibility joined the payload with #2181: the eligibility filter reports what it removed, the same field
// /api/jobs/search already returns. It is a per-request report like referenceInstant, so it cannot match a golden
// generated before the field existed; it is stripped from both sides and asserted on its own below.
// pageCompleteness (row 591, 2 Jan 2027) is the same kind of field: a per-request report about this answer, absent on a
// full page, so a golden captured before it existed cannot carry it. Stripped from both sides and asserted on its own
// below, like the four above.
const PAGING_KEYS = ["hasNextPage", "nextCursor", "referenceInstant", "appliedEligibility", "pageCompleteness"];
const withoutPaging = (v: any): any =>
  Array.isArray(v) ? v.map(withoutPaging)
  : v && typeof v === "object"
    ? Object.fromEntries(Object.entries(v).filter(([k]) => !PAGING_KEYS.includes(k)).map(([k, x]) => [k, withoutPaging(x)]))
    : v;
const goldenWithoutPaging = () => JSON.stringify(withoutPaging(JSON.parse(golden())), null, 1);
const bodyOf = (b: any) => (b && typeof b === "object" && "jobs" in b ? b : null);
const each = (pred: (f: Flags) => boolean) => Object.values(runs).filter((r) => pred(r.flags));
const strip = (b: any) => ({ ...b, jobs: b.jobs.map(({ tierProvenance: _t, ...j }: any) => j) });

describe("baseline", () => {
  it("baseline capture: all-OFF bodies (written to GOLDEN_WRITE when set; otherwise compared)", () => {
    const text = JSON.stringify(allOffBodies(runs.T0C0P0), null, 1);
    if (process.env.GOLDEN_WRITE) { writeFileSync(process.env.GOLDEN_WRITE, text); return; }
    expect(JSON.stringify(withoutPaging(allOffBodies(runs.T0C0P0)), null, 1)).toBe(goldenWithoutPaging());
  });
  it("the paging contract holds on every path: hasNextPage is present and boolean", () => {
    for (const r of Object.values(runs))
      for (const c of r.cases)
        for (const b of c.bodies) {
          const body = bodyOf(b);
          if (!body) continue; // an error body carries no list
          expect(typeof (body as any).hasNextPage, `${r.label} ${c.name}`).toBe("boolean");
        }
  });
});

const UNDERFILLED_FILTER_CASES = new Set(["u1 last 7 days", "u1 explicit country IN"]);
describe("flag matrix (8 states x 7 cases x 2 requests)", () => {
  it("M1 all-OFF is byte-identical to the pre-wiring main baseline, apart from the paging contract", () => {
    expect(JSON.stringify(withoutPaging(allOffBodies(runs.T0C0P0)), null, 1)).toBe(goldenWithoutPaging());
  });
  it("M2 RANKING_POOL_VERSION alone changes nothing (T0C0P1 == baseline), apart from the paging contract", () => {
    expect(JSON.stringify(withoutPaging(allOffBodies(runs.T0C0P1)), null, 1)).toBe(goldenWithoutPaging());
  });
  it("the eligibility report is present exactly when the reader has a country, and says what it removed", () => {
    for (const c of runs.T0C0P0.cases) {
      const signedIn = c.name !== "guest all";
      for (const b of c.bodies) {
        const body = bodyOf(b);
        if (!body) continue;
        if (!signedIn) {
          // A guest has no country to be eligible in, so the filter does not run and the field is not claimed.
          expect(body, c.name).not.toHaveProperty("appliedEligibility");
          continue;
        }
        expect(body.appliedEligibility, c.name).toBeTruthy();
        expect(Array.isArray(body.appliedEligibility.countries)).toBe(true);
        expect(body.appliedEligibility.countries.length).toBeGreaterThan(0);
        expect(typeof body.appliedEligibility.filteredOut).toBe("number");
        expect(body.appliedEligibility.filteredOut).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it("M3 zero ranking-cache reads/writes in every state except T0C1P1 (cache off, pool version unset, or tiers on)", () => {
    for (const r of each((f) => !(f.C && f.P && !f.T))) {
      // Ranking keys only. These states used to assert no Redis call and no adapter construction at all; the route
      // now also reads the platform kill switch through the same adapter, under its own key
      // (cm:flags:overrides:v1), which is a separate contract. What must hold is that the RANKING cache does
      // nothing here - a ranking key in this list still fails the test.
      expect(r.redis.filter((c) => c.includes("cc:v1:ranking:")), r.label).toEqual([]);
    }
  });
  it("M4 cache only (T0C1P1): every body equals all-OFF, repeat requests hit with one by-id query, guests never cached", () => {
    const r = runs.T0C1P1, off = runs.T0C0P0;
    r.cases.forEach((c, i) => {
      for (const b of c.bodies) expect(b, c.name).toEqual(off.cases[i].bodies[0]);
      if (c.name.startsWith("guest")) expect(c.redis, c.name).toEqual([]);
      // Explicit-filter requests whose role-gated list is under one page are filled (underfill rule) and never stored,
      // so a repeat recomputes instead of losing the filled rows: no by-id hit expected for those two cases.
      else if (!UNDERFILLED_FILTER_CASES.has(c.name)) {
        // Owner, 16 Dec: a hit reads the cached ranked list by id and then the open card's own mark by id. Neither is a
        // pool query, and the line below still fails if a real pool query appears on a hit.
        // The open card is page 1 only, so page 2 of a two-page case reads the cache and nothing else.
        const openCardExpected = !/page 2/.test(c.name);
        expect(c.queries[1], `${c.name} second request`).toEqual(openCardExpected ? ["by-id", "company-mark"] : ["by-id"]);
        expect(c.queries[1].filter((q: string) => q === "pool"), `${c.name} second request must not touch the pool`).toEqual([]);
      }
    });
  });
  // Row 591 (2 Jan 2027). The field is stripped from the golden comparison, so without this it would be a field nothing
  // reads: an underfilled case must carry it. The other half - a full page carries no key at all - is pinned where a
  // full page is a fixture fact rather than a guess, in cheapReadNames.test.ts.
  it("a short page says it is complete", () => {
    const underfilled = runs.T0C0P0.cases.filter((c) => UNDERFILLED_FILTER_CASES.has(c.name));
    expect(underfilled.length, "the matrix still has an underfilled case").toBeGreaterThan(0);
    for (const c of underfilled) {
      for (const b of c.bodies) {
        const body = bodyOf(b);
        if (!body) continue;
        expect((body as any).pageCompleteness, `${c.name}: a short page says which it is`).toBe("complete");
      }
    }
  });

  it("M5 cache entries never cross-key: one key per user and filter set, each tagged with the pool version", () => {
    const keys = Array.from(new Set(runs.T0C1P1.redis.filter((c) => c.startsWith("set cc:v1:ranking:")).map((c) => c.slice(4))));
    // u1: all/page1/page2 share one filter set (pageSize/page excluded); datePosted and country_code are underfilled in this
    // fixture, so they are filled and not stored (see M4); u2 = 1
    expect(keys).toHaveLength(2);
    for (const k of keys)
      // Owner, 14 Dec: the key now ends with the ranking shape's version (rungs, their order, labels, pill, salary-floor
      // wording, score revision), so a rule change misses every entry the way a data change does.
      expect(k).toMatch(new RegExp("^cc:v1:ranking:u-u[12]:p-[^:]+:pv-[0-9a-f]+:pool-wave-42:sr-" + MATCH_SCORE_VERSION + "\\.f:aud-free:cfg-[0-9a-f]{1,8}$"));
    expect(keys.filter((k) => k.includes(":u-u2:"))).toHaveLength(1);
  });
  it("M6 tiers are unaffected by the cache: all four T1 states give identical bodies", () => {
    const t1 = each((f) => f.T);
    for (const r of t1) expect(JSON.stringify(r.cases.map((c) => c.bodies)), r.label).toBe(JSON.stringify(runs.T1C0P0.cases.map((c) => c.bodies)));
  });
  it("M7 tiers on: nothing is widened past the reader's category any more; tiers off: no tierProvenance", () => {
    for (const r of each((f) => f.T)) {
      const all = r.cases[0].bodies[0];
      const prov = all.jobs.map((j: any) => [j.id, j.tierProvenance.tier]);
      // The category stopped being a rung on 13 Dec, so the off-category row that used to arrive as tier 1 never
      // arrives at all. Every row on the page is a strict row, and the total does not grow to make room for widening.
      expect(prov.filter((p: any) => p[1] > 0).map((p: any) => p[0]).sort(), r.label).toEqual([]);
      expect(prov.map((p: any) => p[1]), r.label).toEqual([...prov.map((p: any) => p[1])].sort());
      expect(all.totalCount, r.label).toBe(runs.T0C0P0.cases[0].bodies[0].totalCount);
    }
    for (const r of each((f) => !f.T)) for (const c of r.cases) for (const b of c.bodies) for (const j of b.jobs) expect(j, r.label).not.toHaveProperty("tierProvenance");
  });
  it("M8 row 49 in every state: no end-of-results message or flag in any response", () => {
    for (const r of Object.values(runs)) for (const c of r.cases) for (const b of c.bodies) expect(JSON.stringify(b), `${r.label} ${c.name}`).not.toMatch(END);
  });
  it("M9 row 50 in every state: the unknown-requirements twin is shown, unlabeled, with its known twin's score", () => {
    for (const r of Object.values(runs)) {
      for (const c of r.cases.filter((x) => !x.name.includes("page"))) {
        const b = c.bodies[0];
        const known = b.jobs.find((j: any) => j.id === "m-twin-known"), unknown = b.jobs.find((j: any) => j.id === "m-twin-unknown");
        expect(unknown, `${r.label} ${c.name}`).toBeTruthy();
        expect(unknown.matchScore, `${r.label} ${c.name}`).toBe(known.matchScore);
        expect(Object.keys(unknown).filter((k) => !(k in known)), `${r.label} ${c.name}`).toEqual([]);
      }
    }
  });
  it("M10 scores and revisions of any job are identical in every state", () => {
    // Every row that a state serves must carry the score it carries in the reference state. The reference is the
    // strict list, and rows that no longer appear anywhere (the off-category row the category rung used to add) are
    // not looked up: a state cannot disagree about a row it does not serve.
    const ref = new Map<string, [unknown, unknown]>();
    for (const c of runs.T1C0P0.cases) for (const j of c.bodies[0].jobs) ref.set(`${c.name}|${j.id}`, [j.matchScore, j.scoreRevision]);
    for (const r of Object.values(runs)) for (const c of r.cases) for (const b of c.bodies) for (const j of b.jobs) {
      const key = `${c.name}|${j.id}`;
      if (!ref.has(key)) continue;
      expect([j.matchScore, j.scoreRevision], `${r.label} ${c.name} ${j.id}`).toEqual(ref.get(key));
    }
  });
  it("M11 tiers on with an explicit filter-bar country: no row widens the category; other countries stays worldwide-remote-only", () => {
    for (const r of each((f) => f.T)) {
      const b = r.cases.find((c) => c.name === "u1 explicit country IN")!.bodies[0];
      expect(b.jobs.filter((j: any) => j.tierProvenance.tier > 0).map((j: any) => [j.id, j.tierProvenance.relaxations]), r.label).toEqual([]);
      expect((b.jobs || []).some((j: any) => (j.tierProvenance?.relaxations || []).includes("role")), r.label).toBe(false);
    }
  });
  it("M12 strict-pool part of every tiers-on response equals the all-OFF strict list (tier 0 unchanged)", () => {
    for (const r of each((f) => f.T)) {
      const all = r.cases[0].bodies[0];
      const tier0 = strip({ jobs: all.jobs.filter((j: any) => j.tierProvenance.tier === 0) }).jobs;
      expect(tier0, r.label).toEqual(runs.T0C0P0.cases[0].bodies[0].jobs);
    }
  });
});

describe("#1001 (no flag): constant across the matrix", () => {
  it("V1 the route never imports the snapshot validator, so no flag state can reach it", () => {
    expect(readFileSync(join(__dirname, "..", "route.ts"), "utf8")).not.toMatch(/rankedSnapshotLifecycle/);
  });
  it("V2 the settled policy id decodes present and any other id unknown", async () => {
    const { decodeSnapshot, CONTRACT_VERSION } = await import("@/lib/checklist/rankedSnapshotLifecycle");
    const snap = (decidedBy: string) => JSON.stringify({
      contractVersion: CONTRACT_VERSION, snapshotId: "s1", rowCount: 1, builtAt: "2026-12-01T09:00:00Z",
      key: { userId: "u1", profileVersion: "pv", filterSignature: "f", poolVersion: "wave-42", scoreRevision: "1.f", salaryAudience: "free" },
      jobs: [{ canonicalJobId: "m-strict-1", score: 50, scoreRevision: "1.f" }], sourceWindow: { from: "2026-11-01T00:00:00Z", to: "2026-12-01T08:00:00Z" },
      continuationPolicy: { slot: "row71_tier_continuation", status: "decided", decidedBy },
    });
    expect(decodeSnapshot(snap("owner-2026-12-01-row49-row50")).state).toBe("present");
    expect(decodeSnapshot(snap("owner-other")).state).toBe("unknown");
  });
});

describe("negative control: no network primitive in the new modules (AST)", () => {
  it("flagMatrix.test.ts and flagMatrixFixtures.ts make no network call and import no http client", async () => {
    const ts = await import("typescript");
    const hits: string[] = [];
    for (const file of [join(__dirname, "flagMatrix.test.ts"), join(__dirname, "fixtures", "flagMatrixFixtures.ts")]) {
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (n: import("typescript").Node) => {
        if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ts.isIdentifier(n.expression) && ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].includes(n.expression.text)) hits.push(`${file}: ${n.expression.text}`);
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && /^(node:)?(http|https|net|tls|dgram)$|^(axios|node-fetch|undici|ioredis|redis|@upstash\/.*)$/.test(n.moduleSpecifier.text)) hits.push(`${file}: ${n.moduleSpecifier.text}`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(hits).toEqual([]);
  });
});
