// Offline flip rehearsal: walks #1006's recommended flip order (tiers first; cache only while tiers off; flip back in
// reverse), simulating each config state in-process. Per step it runs #1006's 7 matrix cases (miss then hit, against a
// Redis store that persists across steps like a live one) and every edge fixture, asserts the step's expectation, and
// emits one evidence table per step in #1003's checklist format. REHEARSAL_OUT=<path> writes the tables as markdown.
// No real flag is ever set: process.env of this test process only.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EDGE_CASES } from "./fixtures/edgeCases";
import { MATRIX_CASES } from "./fixtures/flagMatrixFixtures";
import { applyFlags, call, ENV, label, MATRIX_NOW, reset, setTables, setupEnv, state, type Flags, type Get } from "./fixtures/routeHarness";

vi.mock("@supabase/supabase-js", async () => (await import("./fixtures/routeHarness")).supabaseModule());
vi.mock("@/lib/cache/redis", async () => (await import("./fixtures/routeHarness")).redisModule());
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

type Expect = "baseline" | "tiers";
interface Step { n: number; do: string; flags: Flags; pool?: string; expect: Expect; cache: "none" | "miss-then-hit"; live: string; replay: string }
const OFF = { T: false, C: false, P: false };
const STEPS: Step[] = [
  { n: 0, do: "Merge #1001, #995, #1000 with every flag unset", flags: OFF, expect: "baseline", cache: "none", live: "Recommended unchanged; no `tierProvenance`; no Redis traffic", replay: "995.1, 1001.1-1001.2" },
  { n: 1, do: "Set `TIER_CONTINUATION_ENABLED=true` (Preview, then Production)", flags: { ...OFF, T: true }, expect: "tiers", cache: "none",
    live: "Widened jobs after the strict ones with `tierProvenance` tier 1 `[\"geography\"]` / tier 2 `[\"geography\",\"occupation\"]`; larger `totalCount`; no end message; unknown-requirements jobs unlabeled; same scores", replay: "995.2-995.5" },
  { n: 2, do: "Unset `TIER_CONTINUATION_ENABLED` (flip back, or before any cache step)", flags: OFF, expect: "baseline", cache: "none", live: "Same as step 0", replay: "995.6" },
  { n: 3, do: "Set `SHARED_RANKING_CACHE_ENABLED=true`, `RANKING_POOL_VERSION` unset", flags: { ...OFF, C: true }, expect: "baseline", cache: "none", live: "Zero Redis reads/writes; responses unchanged", replay: "1000.1" },
  { n: 4, do: "Set `RANKING_POOL_VERSION=wave-42`; load twice as the same signed-in user", flags: { ...OFF, C: true, P: true }, pool: "wave-42", expect: "baseline", cache: "miss-then-hit",
    live: "First load writes one `cc:v1:ranking:u-…:pool-wave-42:…` key per user and filter set; second load hits (one by-id jobs query), identical body; guests never cached", replay: "1000.2" },
  { n: 5, do: "Bump `RANKING_POOL_VERSION=wave-43` (new ingestion wave)", flags: { ...OFF, C: true, P: true }, pool: "wave-43", expect: "baseline", cache: "miss-then-hit", live: "Miss on a new `pool-wave-43` key, then hit; bodies unchanged", replay: "1000.3" },
  { n: 6, do: "Flip back: unset `RANKING_POOL_VERSION`", flags: { ...OFF, C: true }, expect: "baseline", cache: "none", live: "Cache I/O stops at once; responses unchanged", replay: "1000.4 (part 1)" },
  { n: 7, do: "Flip back: unset `SHARED_RANKING_CACHE_ENABLED`", flags: OFF, expect: "baseline", cache: "none", live: "Same as step 0", replay: "1000.4" },
  { n: 8, do: "Guard (not a step): tiers and cache both on, pool set, by mistake", flags: { T: true, C: true, P: true }, pool: "wave-42", expect: "tiers", cache: "none",
    live: "Exactly step 1's output; zero Redis traffic (cache bypassed with tiers on)", replay: "M3, M6" },
];

const GOLDEN: Record<string, any> = JSON.parse(readFileSync(join(__dirname, "fixtures", "flag-matrix-all-off.golden.json"), "utf8"));
const NAMES = MATRIX_CASES.map(([n]) => n);
interface StepRun { step: Step; bodies: Record<string, any[]>; queries: Record<string, string[][]>; redis: string[]; fixtures: Array<{ id: string; ok: boolean; error?: string }> }

let GET: Get;
const runs: StepRun[] = [];
const live = new Map<string, string>(); // persists across steps, like a real Redis

beforeAll(async () => {
  setupEnv();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MATRIX_NOW);
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
  for (const step of STEPS) {
    applyFlags(step.flags, step.pool);
    setTables();
    state.redis = live;
    state.redisCalls = [];
    const run: StepRun = { step, bodies: {}, queries: {}, redis: [], fixtures: [] };
    for (const [name, qs, tok] of MATRIX_CASES) {
      const a = await call(GET, qs, tok), b = await call(GET, qs, tok);
      run.bodies[name] = [a.body, b.body];
      run.queries[name] = [a.queries, b.queries];
    }
    run.redis = [...state.redisCalls];
    for (const c of EDGE_CASES.filter((e) => e.applies?.(step.flags) ?? true)) {
      reset(step.flags);
      try { await c.run(GET, step.flags); run.fixtures.push({ id: c.id, ok: true }); }
      catch (e: any) { run.fixtures.push({ id: c.id, ok: false, error: String(e?.message ?? e).split("\n")[0] }); }
    }
    runs.push(run);
  }
  if (process.env.REHEARSAL_OUT) writeFileSync(process.env.REHEARSAL_OUT, render());
}, 180000);
afterAll(() => { vi.useRealTimers(); for (const k of ENV) delete process.env[k]; });

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const tier0 = (b: any) => b.jobs.filter((j: any) => j.tierProvenance?.tier === 0).map(({ tierProvenance: _t, ...j }: any) => j);

function render(): string {
  const out = ["<!-- generated by flipRehearsal.test.ts with REHEARSAL_OUT; do not edit by hand -->"];
  runs.forEach((r, i) => {
    const prev = runs[i - 1];
    const changed = prev ? NAMES.filter((n) => !same(r.bodies[n][0], prev.bodies[n][0])) : [];
    const identical = prev ? NAMES.filter((n) => same(r.bodies[n][0], prev.bodies[n][0])) : [];
    const vsGolden = NAMES.filter((n) => same(r.bodies[n][0], GOLDEN[n]) && same(r.bodies[n][1], GOLDEN[n]));
    const gets = r.redis.filter((c) => c.startsWith("get ")).length, sets = r.redis.filter((c) => c.startsWith("set "));
    const pools = Array.from(new Set(sets.map((c) => c.match(/:pool-([^:]+):/)?.[1])));
    const growth = changed.map((n) => `${n} (totalCount ${prev.bodies[n][0].totalCount}→${r.bodies[n][0].totalCount})`);
    const what = [
      prev ? (changed.length ? `Bodies: ${changed.length}/7 cases changed: ${growth.join("; ")}` : "Bodies: none of 7 cases changed") : "Starting state",
      `Redis: ${gets} get / ${sets.length} set${sets.length ? ` (${sets.length} keys, pool ${pools.join(", ")})` : ""}`,
    ].join(". ");
    const ident = [
      prev ? `${identical.length}/7 cases identical to step ${prev.step.n}` : "",
      `${vsGolden.length}/7 byte-identical to pre-wiring main (both requests)`,
      r.step.expect === "tiers" ? `tier-0 slice of "u1 all" ${same(tier0(r.bodies["u1 all"][0]), GOLDEN["u1 all"].jobs) ? "=" : "≠"} pre-wiring list` : "",
    ].filter(Boolean).join("; ");
    const fx = r.fixtures.filter((f) => f.ok).length;
    const replay = `${r.step.replay}; edge fixtures ${fx}/${r.fixtures.length} pass (${r.fixtures.map((f) => f.id + (f.ok ? "" : "✗")).join(" ")})`;
    out.push("", `### Step ${r.step.n}: ${r.step.do}`, `Simulated state \`${label(r.step.flags)}\`${r.step.pool ? `, pool \`${r.step.pool}\`` : ""}.`, "",
      "| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |", "|---|---|---|---|---|---|",
      `| ${r.step.n} | ${r.step.do} | ${what} | ${ident} | ${r.step.live} | ${replay} |`);
  });
  return out.join("\n") + "\n";
}

describe("flip rehearsal (offline, in-process config states only)", () => {
  for (const step of STEPS) {
    describe(`step ${step.n}: ${step.do}`, () => {
      const r = () => runs.find((x) => x.step === step)!;
      it("every applicable edge fixture passes in this state", () => {
        expect(r().fixtures.filter((f) => !f.ok)).toEqual([]);
        expect(r().fixtures.length).toBeGreaterThan(0);
      });
      it("no end-of-results message in any matrix case (row 49)", () => {
        for (const n of NAMES) for (const b of r().bodies[n]) expect(JSON.stringify(b), n).not.toMatch(/end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|exhausted|broadened/i);
      });
      if (step.expect === "baseline") {
        it("every matrix case is byte-identical to pre-wiring main, miss and hit", () => {
          for (const n of NAMES) for (const b of r().bodies[n]) expect(JSON.stringify(b, null, 1), n).toBe(JSON.stringify(GOLDEN[n], null, 1));
        });
      } else {
        it("tiers: strict part equals pre-wiring list, widened jobs shown after it, identical to step 1", () => {
          const all = r().bodies["u1 all"][0];
          expect(tier0(all)).toEqual(GOLDEN["u1 all"].jobs);
          expect(all.totalCount).toBeGreaterThan(GOLDEN["u1 all"].totalCount);
          expect(same(r().bodies, runs.find((x) => x.step.n === 1)!.bodies)).toBe(true);
        });
      }
      if (step.cache === "none") {
        it("zero Redis reads or writes", () => expect(r().redis).toEqual([]));
      } else {
        it("signed-in cases miss then hit with one by-id query on the step's pool key; guests never cached", () => {
          const sets = r().redis.filter((c) => c.startsWith("set "));
          expect(sets).toHaveLength(4); // u1 x 3 filter sets + u2 (as #1006 M5)
          for (const s of sets) expect(s).toContain(`:pool-${step.pool}:`);
          for (const n of NAMES.filter((x) => !x.startsWith("guest"))) {
            const q = r().queries[n][1];
            // u1 page 2 shares page 1's filter set, so both its requests hit.
            expect(q, n).toEqual(["by-id"]);
          }
          expect(r().redis.some((c) => c.includes("u-guest") || c.includes("u-null"))).toBe(false);
        });
      }
    });
  }
});
