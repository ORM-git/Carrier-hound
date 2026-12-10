import { describe, expect, it } from "vitest";
import { runTierFanout, type TierQueryOutcome } from "../tierFanout";

// Owner, 10 Dec: the tier cascade ran one full pool query after another, which is where a resume request's
// seconds went. It now runs three at a time. These tests pin the only thing that matters about that change: the
// composed result must be exactly what the sequential loop produced, in declared order, including the cases where
// a tier returns nothing, a tier fails, and the page is already covered before the next query would have run.

type Row = { id: string };

const ORDER = ["role", "salary", "seniority", "place", "work_model", "date", "job_type", "other_countries"];

/** Rows per tier; the last tier is deliberately empty, which is where an ordering bug would hide. */
const ROWS: Record<string, Row[]> = {
  role: [{ id: "r1" }, { id: "r2" }],
  salary: [{ id: "s1" }],
  seniority: [],
  place: [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
  work_model: [{ id: "w1" }],
  date: [{ id: "d1" }],
  job_type: [{ id: "j1" }],
  other_countries: [],
};

async function run(opts: {
  concurrency: number;
  order?: string[];
  rows?: Record<string, Row[]>;
  coveredAfter?: number;
  failAt?: string;
  timeoutAt?: string;
  delays?: Record<string, number>;
}) {
  const applied: { relaxation: string; index: number; rows: Row[] }[] = [];
  const issued: string[] = [];
  const rows = opts.rows || ROWS;
  const order = opts.order || ORDER;
  let appliedCount = 0;
  const result = await runTierFanout<Row>({
    order,
    concurrency: opts.concurrency,
    covered: () => (opts.coveredAfter === undefined ? false : appliedCount >= opts.coveredAfter),
    query: async (relaxation): Promise<TierQueryOutcome<Row>> => {
      issued.push(relaxation);
      // Completion order is the reverse of declared order, so anything that relies on it would show up.
      await new Promise((r) => setTimeout(r, opts.delays?.[relaxation] ?? 5));
      if (opts.timeoutAt === relaxation) return { kind: "timeout" };
      if (opts.failAt === relaxation) return { kind: "error", error: new Error("boom") };
      return { kind: "ok", rows: rows[relaxation] || [] };
    },
    apply: (relaxation, index, tierRows) => {
      applied.push({ relaxation, index, rows: tierRows });
      appliedCount++;
    },
  });
  return { applied, issued, result };
}

describe("tier fan-out keeps the sequential result", () => {
  it("composes the same tiers in the same order at 3 at a time as one at a time", async () => {
    const delays: Record<string, number> = { role: 25, salary: 20, seniority: 15, place: 10, work_model: 5 };
    const sequential = await run({ concurrency: 1, delays });
    const parallel = await run({ concurrency: 3, delays });
    expect(parallel.applied).toEqual(sequential.applied);
    expect(parallel.result).toEqual(sequential.result);
    // Every tier ran, including the two that return nothing.
    expect(parallel.applied.map((a) => a.relaxation)).toEqual(ORDER);
    expect(parallel.applied.find((a) => a.relaxation === "seniority")!.rows).toEqual([]);
    expect(parallel.issued).toHaveLength(ORDER.length);
  });

  it("applies nothing from a tier the sequential loop would not have reached", async () => {
    // The page is covered after one tier: the sequential loop stops before launching the second query, so the
    // second tier must not contribute even though a concurrent wave has already run it.
    const sequential = await run({ concurrency: 1, coveredAfter: 1 });
    const parallel = await run({ concurrency: 3, coveredAfter: 1 });
    expect(sequential.applied.map((a) => a.relaxation)).toEqual(["role"]);
    expect(parallel.applied).toEqual(sequential.applied);
    expect(parallel.result.ok).toBe(true);
  });

  it("stops at the first failing tier and reports the strict-pool signal", async () => {
    for (const kind of ["fail", "timeout"] as const) {
      const opts = kind === "fail" ? { failAt: "seniority" } : { timeoutAt: "seniority" };
      const sequential = await run({ concurrency: 1, ...opts });
      const parallel = await run({ concurrency: 3, ...opts });
      expect(parallel.applied).toEqual(sequential.applied);
      expect(sequential.applied.map((a) => a.relaxation)).toEqual(["role", "salary"]);
      expect(parallel.result.ok).toBe(false);
      expect(sequential.result.ok).toBe(false);
    }
  });

  it("still runs every tier when none of them fills the page", async () => {
    const sequential = await run({ concurrency: 1, coveredAfter: 99 });
    const parallel = await run({ concurrency: 3, coveredAfter: 99 });
    expect(parallel.applied).toEqual(sequential.applied);
    expect(parallel.result).toEqual({ ok: true, queriesRun: ORDER.length });
  });

  it("never exceeds the concurrency limit in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    await runTierFanout<Row>({
      order: ORDER,
      concurrency: 3,
      covered: () => false,
      query: async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 4));
        inFlight--;
        return { kind: "ok", rows: [] };
      },
      apply: () => {},
    });
    expect(peak).toBe(3);
  });

  it("hands apply the exact value its own query returned, not a recomputed one", async () => {
    // Owner, 10 Dec: the route used to call its answer-set builder twice per tier, once for the query and once
    // inside apply. Pure spreads agree today; a clock read or a counter added later would not, and the ranking
    // would run against different inputs than the query that produced the rows. The query's value now travels
    // with the rows, so the two cannot split.
    const seen: { queried: unknown; applied: unknown }[] = [];
    let clock = 0;
    await runTierFanout<Row, { at: number }>({
      order: ["role", "salary", "seniority"],
      concurrency: 3,
      covered: () => false,
      query: async () => {
        clock += 1;
        return { kind: "ok", rows: [{ id: `r${clock}` }], meta: { at: clock } };
      },
      apply: (_relaxation, index, rows, meta) => {
        seen[index] = { queried: meta, applied: meta };
        expect(rows).toHaveLength(1);
      },
    });
    expect(seen).toEqual([
      { queried: { at: 1 }, applied: { at: 1 } },
      { queried: { at: 2 }, applied: { at: 2 } },
      { queried: { at: 3 }, applied: { at: 3 } },
    ]);
    // Three distinct values reached three distinct applies: a recomputation would have produced one shared value.
    expect(new Set(seen.map((s) => (s.applied as { at: number }).at)).size).toBe(3);
  });

  it("a single-tier order behaves like the old loop", async () => {
    const sequential = await run({ concurrency: 1, order: ["role"] });
    const parallel = await run({ concurrency: 3, order: ["role"] });
    expect(parallel.applied).toEqual(sequential.applied);
    expect(parallel.result).toEqual({ ok: true, queriesRun: 1 });
  });

  it("an empty order runs nothing", async () => {
    const out = await run({ concurrency: 3, order: [] });
    expect(out.applied).toEqual([]);
    expect(out.result).toEqual({ ok: true, queriesRun: 0 });
  });
});
