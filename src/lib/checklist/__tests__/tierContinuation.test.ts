import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { continueAcrossTiers, ROW71_MATRIX, snapshotServing, validateTierPlan, type PoolJob, type TierPlan, type TierPool } from "../tierContinuation";

const plan: TierPlan = { declaredOrder: ["geography", "occupation"], tiers: [{ tier: 0, relaxes: null }, { tier: 1, relaxes: "geography" }, { tier: 2, relaxes: "occupation" }] };
const j = (id: string, extra: Partial<PoolJob> = {}): PoolJob => ({ canonicalJobId: id, ...extra });
const pools: TierPool[] = [
  { tier: 0, freshness: "fresh", jobs: [j("a"), j("b", { requirementsKnown: false, eligibility: "unknown" }), j("c")] },
  { tier: 1, freshness: "fresh", jobs: [j("a"), j("d"), j("e", { eligibility: "unknown" })] }, // a repeats from tier 0
  { tier: 2, freshness: "stale_servable", jobs: [j("f"), j("d"), j("g")] },
];
const run = (cursor: { tier: number; offset: number } | null, pageSize = 4, shownIds: string[] = [], p = pools) =>
  continueAcrossTiers({ plan, pools: p, cursor, pageSize, shownIds });
const END = /end.?of.?results|no more (results|jobs)|endMessage|end_message|isEnd|reachedEnd|showEnd/i;
const ROW50 = /eligib|requirement|penalt|down.?rank|demot|unknown/i;

describe("tier definitions", () => {
  it("accept the declared order and reject undeclared or out-of-order relaxations", () => {
    expect(validateTierPlan(plan)).toEqual([]);
    expect(validateTierPlan({ ...plan, tiers: [plan.tiers[0], { tier: 1, relaxes: "seniority" as never }] })).toEqual(["tier 1 relaxes seniority; declared order expects geography"]);
    expect(validateTierPlan({ declaredOrder: ["geography", "salary" as never], tiers: [plan.tiers[0]] })[0]).toMatch(/undeclared relaxation: salary/);
    expect(validateTierPlan({ ...plan, tiers: [plan.tiers[0], { tier: 1, relaxes: "occupation" }] })[0]).toMatch(/expects geography/);
    expect(validateTierPlan({ ...plan, tiers: [{ tier: 0, relaxes: "geography" }] })).toContain("tier 0 must be strict (relaxes null)");
    expect(validateTierPlan({ declaredOrder: ["geography", "geography"], tiers: [plan.tiers[0]] })).toContain("declaredOrder repeats a relaxation");
    expect(run(null, 4, [], pools).state).toBe("has_more");
    expect(continueAcrossTiers({ plan: { ...plan, tiers: [plan.tiers[0], { tier: 1, relaxes: "occupation" }] }, pools, cursor: null, pageSize: 3, shownIds: [] }).state).toBe("rejected");
  });
  it("continuation follows the declared tier order across pages", () => {
    const p1 = run(null);
    expect(p1.jobs.map((x) => [x.canonicalJobId, x.tier])).toEqual([["a", 0], ["b", 0], ["c", 0], ["d", 1]]);
    const p2 = run(p1.nextCursor, 4, p1.jobs.map((x) => x.canonicalJobId));
    expect(p2.jobs.map((x) => [x.canonicalJobId, x.tier])).toEqual([["e", 1], ["f", 2], ["g", 2]]);
    expect(p2.state).toBe("exhausted_all_tiers");
    expect(p2.nextCursor).toBeNull();
  });
});

describe("tier provenance and the row 49 terminal state", () => {
  it("every job carries its tier and cumulative relaxations; repeats keep the stricter tier", () => {
    const all = run(null, 50);
    expect(all.jobs).toEqual([
      { canonicalJobId: "a", tier: 0, relaxations: [], rankInTier: 1 }, { canonicalJobId: "b", tier: 0, relaxations: [], rankInTier: 2 },
      { canonicalJobId: "c", tier: 0, relaxations: [], rankInTier: 3 }, { canonicalJobId: "d", tier: 1, relaxations: ["geography"], rankInTier: 2 },
      { canonicalJobId: "e", tier: 1, relaxations: ["geography"], rankInTier: 3 }, { canonicalJobId: "f", tier: 2, relaxations: ["geography", "occupation"], rankInTier: 1 },
      { canonicalJobId: "g", tier: 2, relaxations: ["geography", "occupation"], rankInTier: 3 },
    ]);
    expect(all.tiers.map((t) => t.freshness)).toEqual(["fresh", "fresh", "stale_servable"]);
  });
  it("exhausted_all_tiers is a data state with no end-message field or wording anywhere", () => {
    const done = run(null, 50);
    expect(done.state).toBe("exhausted_all_tiers");
    expect(JSON.stringify(done)).not.toMatch(END);
    const empty = run(null, 5, [], [{ tier: 0, freshness: "fresh", jobs: [] }]);
    expect(empty).toMatchObject({ state: "exhausted_all_tiers", jobs: [] });
    expect(JSON.stringify(empty)).not.toMatch(END);
  });
  it("an exhausted strict tier widens and shows the widened jobs", () => {
    const widened = run(null, 2, ["a", "b", "c"]);
    expect(widened.jobs.map((x) => [x.canonicalJobId, x.relaxations])).toEqual([["d", ["geography"]], ["e", ["geography"]]]);
  });
});

describe("row 50: unknown requirements pass by default", () => {
  const strip = (p: TierPool[], mode: "known" | "unknown" | "none") =>
    p.map((pool) => ({ ...pool, jobs: pool.jobs.map(({ canonicalJobId }) => (mode === "none" ? { canonicalJobId } : { canonicalJobId, requirementsKnown: mode === "known", eligibility: mode === "known" ? ("eligible" as const) : ("unknown" as const) })) }));
  it("unknown, known and absent eligibility give byte-identical output", () => {
    const outs = (["known", "unknown", "none"] as const).map((m) => JSON.stringify(run(null, 50, [], strip(pools, m))));
    expect(outs[1]).toBe(outs[0]);
    expect(outs[2]).toBe(outs[0]);
  });
  it("an unknown-eligibility job keeps its pool rank and carries no label", () => {
    const out = run(null, 50);
    expect(out.jobs.find((x) => x.canonicalJobId === "b")).toEqual({ canonicalJobId: "b", tier: 0, relaxations: [], rankInTier: 2 });
    expect(JSON.stringify(out)).not.toMatch(ROW50);
  });
});

describe("snapshot drop / backfill", () => {
  it("expired is dropped with a rebuild decision and reason", () => {
    expect(snapshotServing({ snapshotId: "s7", tier: 1, freshness: "expired" })).toMatchObject({
      serve: "dropped", backfill: { decision: "rebuild", snapshotId: "s7", tier: 1, reason: "snapshot s7 (tier 1) expired" },
    });
  });
  it("stale_servable is labeled and not silently refreshed; fresh is current", () => {
    expect(snapshotServing({ snapshotId: "s8", tier: 0, freshness: "stale_servable" })).toMatchObject({ serve: "labeled_stale", label: "stale_servable", backfill: null });
    expect(snapshotServing({ snapshotId: "s9", tier: 0, freshness: "fresh" })).toMatchObject({ serve: "current", backfill: null });
    expect(snapshotServing({ snapshotId: "s9", tier: 0, freshness: "weird" as never }).serve).toBe("not_served");
  });
  it("continuation refuses an expired pool instead of serving it", () => {
    const out = run(null, 4, [], [{ ...pools[0], freshness: "expired" as never }]);
    expect(out).toMatchObject({ state: "rejected", jobs: [] });
    expect(out.reason).toMatch(/drop and backfill/);
  });
});

describe("negative controls and matrix", () => {
  it("the module imports nothing", () => {
    expect(readFileSync(join(__dirname, "../tierContinuation.ts"), "utf8")).not.toMatch(/^import |require\(/m);
  });
  it("no output emits an end message, eligibility label or ranking penalty", () => {
    const outs = [run(null), run(null, 50), run(null, 2, ["a", "b", "c"]), snapshotServing({ snapshotId: "s", tier: 0, freshness: "expired" }), snapshotServing({ snapshotId: "s", tier: 0, freshness: "stale_servable" })];
    for (const o of outs) {
      expect(o).toMatchObject({ claim: "contract_only", evidenceBasis: "fixture-derived" });
      expect(JSON.stringify(o)).not.toMatch(END);
      expect(JSON.stringify(o)).not.toMatch(ROW50);
    }
  });
  it("matrix names the owner gates without closing row 71", () => {
    expect(ROW71_MATRIX.closeout).toBe("Partial");
    const gates = ROW71_MATRIX.ownerGates.join(" | ");
    for (const g of ["route wiring", "snapshot store", "serving changes", "live behavior verification"]) expect(gates).toContain(g);
  });
});
