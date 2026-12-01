// Offline proof for the owner-run flip probes (scripts/flip-probes) and the flip-day runbook. Responses are recorded
// from the real route through routeHarness (mocked Supabase, in-memory Redis) in the rehearsal's flag states; the
// probe CLI runs with an injected fetch. Nothing here reaches a network or a live environment.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { call, ENV, MATRIX_NOW, reset, setupEnv, type Get } from "./fixtures/routeHarness";
import { judgeBaseline, judgeCache, judgeTiers } from "../../../../../../scripts/flip-probes/judge.mjs";
import { main } from "../../../../../../scripts/flip-probes/probe.mjs";

vi.mock("@supabase/supabase-js", async () => (await import("./fixtures/routeHarness")).supabaseModule());
vi.mock("@/lib/cache/redis", async () => (await import("./fixtures/routeHarness")).redisModule());
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");
const rec: Record<string, any> = {};
const clone = (b: any) => JSON.parse(JSON.stringify(b));

beforeAll(async () => {
  setupEnv();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MATRIX_NOW);
  const GET: Get = (await import("@/app/api/jobs/recommended/route")).GET;
  reset({ T: false, C: false, P: false });
  rec.off = (await call(GET, "pageSize=50", "tok-u1")).body;
  reset({ T: true, C: false, P: false });
  rec.tiers = (await call(GET, "pageSize=50", "tok-u1")).body;
  reset({ T: false, C: true, P: true });
  rec.cache1 = (await call(GET, "pageSize=50", "tok-u1")).body;
  rec.cache2 = (await call(GET, "pageSize=50", "tok-u1")).body;
  reset({ T: true, C: true, P: true });
  rec.both = (await call(GET, "pageSize=50", "tok-u1")).body;
});
afterAll(() => { vi.useRealTimers(); for (const k of ENV) delete process.env[k]; });

const failed = (v: any) => v.checks.filter((c: any) => !c.ok).map((c: any) => c.name);

describe("judges on recorded responses (right answers PASS)", () => {
  it("baseline: flag-off response passes", () => expect(failed(judgeBaseline(rec.off))).toEqual([]));
  it("tiers: tiers-on response passes against the flag-off baseline", () => expect(failed(judgeTiers(rec.tiers, rec.off))).toEqual([]));
  it("cache: two cache-on loads pass against the flag-off baseline", () => expect(failed(judgeCache(rec.cache1, rec.cache2, rec.off))).toEqual([]));
});

describe("judges on deliberately wrong responses (each FAILs)", () => {
  it("baseline FAILs on a tiers-on response and on an error body", () => {
    expect(judgeBaseline(rec.tiers).pass).toBe(false);
    expect(judgeBaseline({ error: "Database service unavailable", jobs: [], totalCount: 0 }).pass).toBe(false);
  });
  it("tiers FAILs when tiers did not turn on", () => expect(judgeTiers(rec.off, rec.off).pass).toBe(false));
  it("tiers FAILs on an added end-of-results flag (row 49)", () => expect(failed(judgeTiers({ ...clone(rec.tiers), endOfResults: true }, rec.off))).toEqual(["row 49: no end-of-results message or flag"]));
  it("tiers FAILs on a 'Not verified' label (row 50)", () => {
    const b = clone(rec.tiers); b.jobs[0].requirementsBadge = "Not verified";
    expect(failed(judgeTiers(b, rec.off))).toEqual(["row 50: no 'not verified' label"]);
  });
  it("tiers FAILs when tier 1 also drops the role", () => {
    const b = clone(rec.tiers); const j = b.jobs.find((x: any) => x.tierProvenance.tier === 1); j.tierProvenance.relaxations = ["geography", "occupation"];
    expect(failed(judgeTiers(b, rec.off))).toEqual([expect.stringMatching(/^relaxations/)]);
  });
  it("tiers FAILs when a widened job is ranked before the strict ones", () => {
    const b = clone(rec.tiers); b.jobs.reverse();
    expect(failed(judgeTiers(b, rec.off))).toContain("strict jobs first, then widened tiers in order");
  });
  it("tiers FAILs when a score moved (scorer must be untouched) or tier 0 changed", () => {
    const b = clone(rec.tiers); b.jobs[0].matchScore += 1;
    expect(failed(judgeTiers(b, rec.off))).toEqual(["tier 0 equals the flag-off list (ids, order, scores)", "same matchScore for every job present in both responses (scorer untouched)"]);
  });
  it("cache FAILs when loads disagree, when tiers are on, and when the list differs from baseline", () => {
    const b = clone(rec.cache2); b.jobs.reverse();
    expect(failed(judgeCache(rec.cache1, b, rec.off))).toContain("second load equals the first (ids, order, scores, totalCount)");
    expect(failed(judgeCache(rec.both, rec.both, rec.off))[0]).toMatch(/^tiers off/);
    const base = clone(rec.off); base.jobs.pop();
    expect(failed(judgeCache(rec.cache1, rec.cache2, base))).toEqual(["responses unchanged vs the flag-off list (ids, order, scores)"]);
  });
});

describe("probe CLI with an injected fetch (no network)", () => {
  const run = async (argv: string[], bodies: any[], opts: { token?: string | null; status?: number; files?: Record<string, string> } = {}) => {
    const calls: Array<{ url: string; init: any }> = [], out: string[] = [], files = { ...(opts.files ?? {}) };
    const fetchImpl = async (url: string, init: any) => {
      calls.push({ url, init });
      const body = bodies[Math.min(calls.length - 1, bodies.length - 1)];
      return { ok: (opts.status ?? 200) < 400, status: opts.status ?? 200, json: async () => clone(body) };
    };
    const env = opts.token === null ? {} : { FLIP_PROBE_TOKEN: opts.token ?? "tok-test" };
    const code = await main(argv, { fetchImpl, env, read: async (p: string) => files[p], write: async (p: string, s: string) => { files[p] = s; }, log: (s: string) => out.push(s) });
    return { code, calls, out: out.join("\n"), files };
  };

  it("baseline saves the response locally and every request is a bodiless GET with the bearer token", async () => {
    const r = await run(["baseline", "--url", "https://example.invalid/", "--save", "b.json"], [rec.off]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/PASS: baseline probe/);
    expect(JSON.parse(r.files["b.json"])).toEqual(rec.off);
    expect(r.calls).toEqual([{ url: "https://example.invalid/api/jobs/recommended?pageSize=50", init: { method: "GET", headers: { Authorization: "Bearer tok-test", Accept: "application/json" } } }]);
  });
  it("tiers PASS exits 0; a wrong (flag-off) response exits 1 with FAIL lines", async () => {
    const files = { "b.json": JSON.stringify(rec.off) };
    expect((await run(["tiers", "--url", "https://e.invalid", "--baseline", "b.json"], [rec.tiers], { files })).code).toBe(0);
    const bad = await run(["tiers", "--url", "https://e.invalid", "--baseline", "b.json"], [rec.off], { files });
    expect(bad.code).toBe(1);
    expect(bad.out).toMatch(/FAIL  every job carries tierProvenance[\s\S]*FAIL: tiers probe/);
  });
  it("cache makes exactly two GETs and passes on recorded cache loads", async () => {
    const r = await run(["cache", "--url", "https://e.invalid", "--baseline", "b.json"], [rec.cache1, rec.cache2], { files: { "b.json": JSON.stringify(rec.off) } });
    expect([r.code, r.calls.length, r.calls.every((c) => c.init.method === "GET" && c.init.body === undefined)]).toEqual([0, 2, true]);
  });
  it("usage, missing token and HTTP errors exit 2 without judging", async () => {
    expect((await run(["flip"], [rec.off])).code).toBe(2);
    expect((await run(["baseline", "--url", "https://e.invalid"], [rec.off], { token: null })).code).toBe(2);
    const e = await run(["baseline", "--url", "https://e.invalid"], [rec.off], { status: 503 });
    expect([e.code, e.out]).toEqual([2, "ERROR: GET https://e.invalid/api/jobs/recommended?pageSize=50 -> HTTP 503"]);
  });
  it("probe.mjs only ever issues GET (static check: one fetch call site, method GET)", () => {
    const src = readFileSync(join(ROOT, "scripts", "flip-probes", "probe.mjs"), "utf8");
    expect(src.match(/fetchImpl\(/g)).toHaveLength(1);
    expect(src).toMatch(/method: "GET"/);
    expect(src).not.toMatch(/method: "(POST|PUT|PATCH|DELETE)"|body:/);
  });
});

describe("runbook cross-check against the rehearsal evidence", () => {
  const runbook = readFileSync(join(ROOT, "docs", "proposed", "flip_day_runbook.md"), "utf8");
  const rehearsal = readFileSync(join(ROOT, "docs", "proposed", "edge_cases_flip_rehearsal.md"), "utf8");
  const signals = Array.from(runbook.matchAll(/Expected live signal \(rehearsal step (\d)\): "(.+)"$/gm)).map((m) => ({ step: m[1], text: m[2] }));

  it("every rehearsal step 0-8 is cited by a card", () => expect(Array.from(new Set(signals.map((s) => s.step))).sort()).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8"]));
  it("every expected live signal is quoted verbatim from that step's rehearsal table row", () => {
    for (const s of signals) {
      const row = rehearsal.split("\n").find((l) => l.startsWith(`| ${s.step} |`));
      expect(row, `step ${s.step}`).toBeDefined();
      expect(row!.split(" | ")[4], `step ${s.step}`).toBe(s.text);
    }
  });
  it("every log line the cards tell the owner to watch exists in the route", () => {
    const route = readFileSync(join(__dirname, "..", "route.ts"), "utf8");
    const lines = Array.from(runbook.matchAll(/`((?:Tier continuation|Ranked-list cache)[^`]*)`/g)).map((m) => m[1]);
    expect(lines.length).toBe(4);
    for (const l of lines) expect(route, l).toContain(`"${l}"`);
  });
});

describe("negative control: no network primitive in this test module (AST)", () => {
  it("flipProbes.test.ts makes no network call; the probe scripts are owner-run tools and excluded by design", async () => {
    const ts = await import("typescript");
    const file = join(__dirname, "flipProbes.test.ts");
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
