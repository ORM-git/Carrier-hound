// Edge-case fixtures for the wired Recommended contracts (#995 tiers, #1000 cache, #1001 validator). Each case runs the
// real route through routeHarness in a flag state and asserts the contract it pins. Shared by edgeCases.test.ts (all 8
// matrix states) and flipRehearsal.test.ts (each flip step). Owner policy: owner-2026-12-01-row49-row50.
import { expect } from "vitest";
import { continueAcrossTiers, type TierPlan } from "@/lib/checklist/tierContinuation";
import { CONTRACT_VERSION as SNAPSHOT_CONTRACT, decodeSnapshot, encodeSnapshot } from "@/lib/checklist/rankedSnapshotLifecycle";
import { MATRIX_JOBS } from "./flagMatrixFixtures";
import { call, END, setPoolVersion, setTables, state, type Flags, type Get } from "./routeHarness";

// Jobs are MATRIX_JOBS[0] (IN, Frontend Developer, engineering, $100k-$120k, 1 day old) with overrides.
const IN = { location: "Bengaluru, India", country_code: "IN", country: "IN" };
const US = { location: "Austin, TX", country_code: "US", country: "US" };
const SALES = { category: "sales" };
const job = (id: string, o: Record<string, unknown> = {}) => ({ ...MATRIX_JOBS[0], id, company: `Co ${id}`, company_id: `co_${id}`, ...o });
const UNKNOWN_REQUIREMENTS = { job_type: null, salary_min: null, salary_max: null, salary_text: null, currency: null, salary_period: null, remote_scope: null, remote_eligibility: null };

const ids = (b: any) => b.jobs.map((j: any) => j.id);
const prov = (b: any) => b.jobs.map((j: any) => [j.id, j.tierProvenance?.tier, j.tierProvenance?.relaxations]);
const noEnd = (b: any, why: string) => expect(JSON.stringify(b), `row 49 (no end message): ${why}`).not.toMatch(END);
const ok = (r: { status: number; body: any }, why: string) => { expect(r.status, why).toBe(200); expect(r.body.error, why).toBeUndefined(); };

export interface EdgeCase {
  id: string;
  title: string;
  /** The contract this fixture pins. */
  contract: string;
  /** Flag states the case applies to (default: all 8). */
  applies?: (f: Flags) => boolean;
  run: (GET: Get, f: Flags) => Promise<void>;
}

export const EDGE_CASES: EdgeCase[] = [
  {
    id: "E1",
    title: "empty result set",
    contract: "No matching jobs: 200 with jobs [] and totalCount 0 for signed-in and guest; no end message (row 49); a cached empty list stays empty",
    async run(GET, f) {
      setTables([]);
      for (const [qs, tok] of [["pageSize=50", "tok-u1"], ["pageSize=50", null], ["pageSize=10&page=3", "tok-u1"]] as const) {
        const a = await call(GET, qs, tok), b = await call(GET, qs, tok);
        for (const r of [a, b]) { ok(r, qs); expect(r.body.jobs, qs).toEqual([]); expect(r.body.totalCount, qs).toBe(0); noEnd(r.body, qs); }
        expect(b.body, `${qs} repeat`).toEqual(a.body);
      }
      if (!(f.C && f.P && !f.T)) expect(state.redisCalls).toEqual([]);
    },
  },
  {
    id: "E2",
    title: "single job",
    contract: "One matching job: shown alone (tier 0 provenance when tiers on, no field when off); the page past it is empty with the same totalCount and no end message",
    async run(GET, f) {
      setTables([job("e-single")]);
      const p1 = await call(GET, "pageSize=1&page=1", "tok-u1"), p2 = await call(GET, "pageSize=1&page=2", "tok-u1");
      ok(p1, "page 1"); ok(p2, "page 2");
      expect(ids(p1.body)).toEqual(["e-single"]);
      expect(p1.body.totalCount).toBe(1);
      if (f.T) expect(p1.body.jobs[0].tierProvenance).toEqual({ tier: 0, relaxations: [] });
      else expect(p1.body.jobs[0]).not.toHaveProperty("tierProvenance");
      expect(p2.body.jobs).toEqual([]);
      expect(p2.body.totalCount).toBe(1);
      noEnd(p1.body, "page 1"); noEnd(p2.body, "page 2");
    },
  },
  {
    id: "E3",
    title: "all requirements unknown (row 50)",
    contract: "A pool where every job has unknown requirements is shown normally: same ids, order and matchScore as its known twin pool, no extra field or label; visitors stay salary-masked",
    async run(GET) {
      const pool = (unknown: boolean) => [job("e-unk-1"), job("e-unk-2", { title: "React Developer" }), job("e-unk-3", { title: "Frontend Engineer", posted_at: "2026-11-28T09:00:00.000Z" })]
        .map((j) => (unknown ? { ...j, ...UNKNOWN_REQUIREMENTS } : j));
      setTables(pool(false));
      const known = await call(GET, "pageSize=50", "tok-u1");
      setTables(pool(true));
      const unknown = await call(GET, "pageSize=50", "tok-u1"), guest = await call(GET, "pageSize=50", null);
      ok(known, "known"); ok(unknown, "unknown"); ok(guest, "guest");
      expect(ids(unknown.body)).toHaveLength(3);
      expect(ids(unknown.body)).toEqual(ids(known.body));
      expect(unknown.body.totalCount).toBe(known.body.totalCount);
      unknown.body.jobs.forEach((j: any, i: number) => {
        const k = known.body.jobs[i];
        expect(j.matchScore, j.id).toBe(k.matchScore);
        expect(Object.keys(j).filter((key) => !(key in k)), `${j.id} extra keys`).toEqual([]);
        expect(j.tierProvenance, j.id).toEqual(k.tierProvenance);
      });
      expect(JSON.stringify(unknown.body)).not.toMatch(/not.?verified|unverified|requirements.?unknown|unknown.?requirements/i);
      for (const j of guest.body.jobs) { expect(j.salary_display, `${j.id} guest`).toBeNull(); expect(j.salary, `${j.id} guest`).toBe(""); }
    },
  },
  {
    id: "E4",
    title: "salary hard gate boundary",
    contract: "salaryMin=100000 keeps salary_min = 100000, drops 99999 and unknown (null) salary, in the strict pool and in every widened tier",
    async run(GET, f) {
      setTables([
        job("e-sal-at", { salary_min: 100000 }), job("e-sal-below", { salary_min: 99999 }), job("e-sal-null", { salary_min: null }),
        job("e-sal-us-at", { ...US, salary_min: 100000 }), job("e-sal-us-below", { ...US, salary_min: 99999 }),
        job("e-sal-occ-at", { ...SALES, title: "Account Executive", salary_min: 150000 }), job("e-sal-occ-below", { ...SALES, title: "Account Executive", salary_min: 99999 }),
      ]);
      const r = await call(GET, "pageSize=50&salaryMin=100000", "tok-u1");
      ok(r, "salaryMin");
      expect([...ids(r.body)].sort()).toEqual(f.T ? ["e-sal-at", "e-sal-occ-at", "e-sal-us-at"] : ["e-sal-at"]);
      if (f.T) expect(prov(r.body)).toEqual([["e-sal-at", 0, []], ["e-sal-us-at", 1, ["geography"]], ["e-sal-occ-at", 2, ["geography", "occupation"]]]);
      noEnd(r.body, "salaryMin");
    },
  },
  {
    id: "E5",
    title: "seniority hard gate boundary",
    contract: "experience=senior keeps only Senior/Sr. titles and experience=3-5 drops Senior/Lead titles, in the strict pool and in every widened tier",
    async run(GET, f) {
      setTables([
        job("e-plain-in"), job("e-sen-in", { title: "Senior Frontend Developer" }), job("e-lead-in", { title: "Lead Frontend Developer" }),
        job("e-plain-us", { ...US }), job("e-sen-us", { ...US, title: "Sr. Frontend Developer" }),
        job("e-sen-occ", { ...SALES, title: "Senior Account Executive" }), job("e-plain-occ", { ...SALES, title: "Account Executive" }),
      ]);
      const senior = await call(GET, "pageSize=50&experience=senior", "tok-u1"), mid = await call(GET, "pageSize=50&experience=3-5", "tok-u1");
      ok(senior, "senior"); ok(mid, "mid");
      expect([...ids(senior.body)].sort(), "senior").toEqual(f.T ? ["e-sen-in", "e-sen-occ", "e-sen-us"] : ["e-sen-in"]);
      expect([...ids(mid.body)].sort(), "mid").toEqual(f.T ? ["e-plain-in", "e-plain-occ", "e-plain-us"] : ["e-plain-in"]);
      noEnd(senior.body, "senior"); noEnd(mid.body, "mid");
    },
  },
  {
    id: "E6",
    title: "tier exhaustion ends in exhausted_all_tiers",
    contract: "Contract: paging every tier ends in state exhausted_all_tiers with nextCursor null, each job once in tier order, no message field; empty pools exhaust at once. Route: paging to the end and past it never shows an end message",
    async run(GET, f) {
      const plan: TierPlan = { declaredOrder: ["geography", "occupation"], tiers: [{ tier: 0, relaxes: null }, { tier: 1, relaxes: "geography" }, { tier: 2, relaxes: "occupation" }] };
      const pools = [{ tier: 0, freshness: "fresh" as const, jobs: [{ canonicalJobId: "a" }, { canonicalJobId: "b" }] },
        { tier: 1, freshness: "fresh" as const, jobs: [{ canonicalJobId: "b" }, { canonicalJobId: "c" }] },
        { tier: 2, freshness: "stale_servable" as const, jobs: [{ canonicalJobId: "d", requirementsKnown: false, eligibility: "unknown" as const }] }];
      let cursor = null as null | { tier: number; offset: number };
      const seen: string[] = [], states: string[] = [];
      for (let i = 0; i < 10; i++) {
        const out = continueAcrossTiers({ plan, pools, cursor, pageSize: 1, shownIds: seen });
        states.push(out.state);
        seen.push(...out.jobs.map((j) => j.canonicalJobId));
        cursor = out.nextCursor;
        if (!cursor) {
          expect(out.state).toBe("exhausted_all_tiers");
          expect(Object.keys(out).sort()).toEqual(["claim", "contractVersion", "evidenceBasis", "fillsSlot", "jobs", "nextCursor", "policy", "reason", "row", "state", "tiers"]);
          expect(out.jobs.every((j) => Object.keys(j).sort().join() === "canonicalJobId,rankInTier,relaxations,tier")).toBe(true);
          break;
        }
      }
      expect(seen).toEqual(["a", "b", "c", "d"]);
      expect(states).toEqual(["has_more", "has_more", "has_more", "exhausted_all_tiers"]);
      const empty = continueAcrossTiers({ plan, pools: [], cursor: null, pageSize: 5, shownIds: [] });
      expect([empty.state, empty.jobs, empty.nextCursor]).toEqual(["exhausted_all_tiers", [], null]);

      // Route: page through the MATRIX pool 2 at a time and one page past the end.
      const all = await call(GET, "pageSize=50", "tok-u1");
      const total = all.body.totalCount;
      expect(total).toBe(f.T ? 7 : 4);
      const paged: string[] = [];
      for (let p = 1; p <= Math.ceil(total / 2) + 1; p++) {
        const r = await call(GET, `pageSize=2&page=${p}`, "tok-u1");
        ok(r, `page ${p}`); noEnd(r.body, `page ${p}`);
        expect(r.body.totalCount, `page ${p}`).toBe(total);
        paged.push(...ids(r.body));
      }
      expect(paged).toEqual(ids(all.body));
    },
  },
  {
    id: "E7",
    title: "tier 1 relaxes saved country only",
    contract: "Tiers on: a role match outside the saved country is tier 1 [geography]; an off-role job (other category or other engineering title) is never tier 1, only tier 2 [geography, occupation]; widened jobs are shown with no end message. An explicit location filter keeps geography hard (only occupation widens). Tiers off: strict pool only",
    async run(GET, f) {
      setTables([job("e-geo-strict"), job("e-geo-us-role", { ...US }), job("e-geo-in-sales", { ...SALES, title: "Account Executive" }), job("e-geo-us-sales", { ...US, ...SALES, title: "Sales Manager" }), job("e-geo-us-data", { ...US, title: "Data Engineer" })]);
      const saved = await call(GET, "pageSize=50", "tok-u1"), loc = await call(GET, "pageSize=50&location=Bengaluru", "tok-u1");
      ok(saved, "saved"); ok(loc, "location");
      noEnd(saved.body, "saved"); noEnd(loc.body, "location");
      if (!f.T) {
        expect(ids(saved.body)).toEqual(["e-geo-strict"]);
        expect(ids(loc.body)).toEqual(["e-geo-strict"]);
        return;
      }
      // Tier 1 is exactly the role match abroad; the off-role engineering job abroad never enters before tier 2.
      expect(prov(saved.body).filter((p: any) => p[1] < 2)).toEqual([["e-geo-strict", 0, []], ["e-geo-us-role", 1, ["geography"]]]);
      expect(prov(saved.body).filter((p: any) => p[1] === 2).map((p: any) => p[0])).toContain("e-geo-in-sales");
      expect(prov(saved.body).filter((p: any) => p[1] === 2).every((p: any) => JSON.stringify(p[2]) === '["geography","occupation"]')).toBe(true);
      expect(prov(loc.body)).toEqual([["e-geo-strict", 0, []], ["e-geo-in-sales", 1, ["occupation"]]]);
    },
  },
  {
    id: "E8",
    title: "cache gate on RANKING_POOL_VERSION",
    contract: "RANKING_POOL_VERSION unset, empty or whitespace: zero cache I/O and no adapter built. Unsafe value (wave:42): zero cache I/O. wave-42 with cache on and tiers off: miss writes one pool-wave-42 key, repeat hits with one by-id query and an identical body; a bump to wave-43 misses on a new key. Any other state: zero cache I/O for every value",
    async run(GET, f) {
      const active = f.C && !f.T;
      let reference: any = null;
      for (const pv of [undefined, "", "   ", "wave:42"]) {
        setPoolVersion(pv);
        state.redisInits = 0;
        const a = await call(GET, "pageSize=50", "tok-u1"), b = await call(GET, "pageSize=50", "tok-u1");
        ok(a, `pool ${JSON.stringify(pv)}`);
        expect([...a.redis, ...b.redis], `pool ${JSON.stringify(pv)}`).toEqual([]);
        if (pv === undefined || !pv.trim()) expect(state.redisInits, `pool ${JSON.stringify(pv)} adapter constructions`).toBe(0);
        expect(b.body).toEqual(a.body);
        reference ??= a.body;
      }
      for (const pv of ["wave-42", "wave-43"]) {
        setPoolVersion(pv);
        const a = await call(GET, "pageSize=50", "tok-u1"), b = await call(GET, "pageSize=50", "tok-u1");
        expect(a.body, pv).toEqual(reference);
        expect(b.body, pv).toEqual(reference);
        if (!active) { expect([...a.redis, ...b.redis], pv).toEqual([]); continue; }
        expect(a.redis.map((c) => c.split(" ")[0]), `${pv} miss`).toEqual(["get", "set"]);
        expect(a.redis[1], pv).toMatch(new RegExp(`:pool-${pv}:`));
        expect(b.redis.map((c) => c.split(" ")[0]), `${pv} hit`).toEqual(["get"]);
        expect(b.queries, `${pv} hit`).toEqual(["by-id"]);
      }
      if (active) expect(Array.from(state.redis.keys()).map((k) => k.match(/:pool-([^:]+):/)![1])).toEqual(["wave-42", "wave-43"]);
    },
  },
  {
    id: "E9",
    title: "validator accepts the settled policy id, rejects lookalikes",
    contract: "snapshotGaps (#1001): decided by exactly owner-2026-12-01-row49-row50 or undecided with null decodes present and encodes; every lookalike id, status/decidedBy mismatch or slot typo decodes unknown and encode throws. Flag-independent",
    async run() {
      const snap = (policy: Record<string, unknown>) => ({
        contractVersion: SNAPSHOT_CONTRACT, snapshotId: "s1", rowCount: 1, builtAt: "2026-12-01T09:00:00Z",
        key: { userId: "u1", profileVersion: "pv", filterSignature: "f", poolVersion: "wave-42", scoreRevision: "1.f", salaryAudience: "free" },
        jobs: [{ canonicalJobId: "m-strict-1", score: 50, scoreRevision: "1.f" }], sourceWindow: { from: "2026-11-01T00:00:00Z", to: "2026-12-01T08:00:00Z" },
        continuationPolicy: { slot: "row71_tier_continuation", ...policy },
      });
      const settled = "owner-2026-12-01-row49-row50";
      for (const p of [{ status: "decided", decidedBy: settled }, { status: "undecided", decidedBy: null }]) {
        expect(decodeSnapshot(JSON.stringify(snap(p))).state, JSON.stringify(p)).toBe("present");
        expect(() => encodeSnapshot(snap(p) as any), JSON.stringify(p)).not.toThrow();
      }
      const lookalikes: Array<Record<string, unknown>> = [
        ...["Owner-2026-12-01-row49-row50", "OWNER-2026-12-01-ROW49-ROW50", ` ${settled}`, `${settled} `, `${settled}\n`, "owner-2026-12-01-row49-row51", "owner-2026-12-02-row49-row50",
          "owner-2026-12-1-row49-row50", "owner-2026-12-01-row49_row50", "owner-2026-12-01-row50-row49", `${settled}-v2`, `x${settled}`, "owner-2026-12-01-row49‐row50", "owner-other", ""]
          .map((decidedBy) => ({ status: "decided", decidedBy })),
        { status: "decided", decidedBy: null }, { status: "undecided", decidedBy: settled }, { status: "Decided", decidedBy: settled },
        { status: "decided", decidedBy: [settled] }, { status: "decided", decidedBy: { id: settled } },
        { slot: "row71_tier_continuations", status: "decided", decidedBy: settled },
      ];
      for (const p of lookalikes) {
        expect(decodeSnapshot(JSON.stringify(snap(p))).state, JSON.stringify(p)).toBe("unknown");
        expect(() => encodeSnapshot(snap(p) as any), JSON.stringify(p)).toThrow(/continuationPolicy/);
      }
    },
  },
];
