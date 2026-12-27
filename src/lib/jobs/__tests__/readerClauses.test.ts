import { describe, expect, it } from "vitest";
import {
  READER_DECISIONS,
  READER_FILTERS,
  READER_ORDER,
  applyReaderClauses,
  carriedInOrder,
  readerClausePlan,
  type Carry,
  type ReaderFilter,
  type ReaderRead,
} from "../readerClauses";

const READS: ReaderRead[] = ["pool", "cheap", "deadline"];

/**
 * The coverage cell. Every read answers for every filter a reader can set: it carries it in the query, applies it to
 * the rows, or names it as dropped. Adding a filter to READER_FILTERS without deciding it fails here as well as at
 * compile time, so the failure is visible in the cell that explains why it matters.
 */
describe("every read answers for every filter", () => {
  for (const read of READS) {
    it(`${read}: each filter is decided, and the order covers the carried ones`, () => {
      for (const filter of READER_FILTERS) {
        const decision = READER_DECISIONS[read][filter];
        expect(decision, `${read} must decide ${filter}`).toMatch(/^(query|js|dropped)$/);
      }
      // The order list must name every filter the read carries, and nothing it does not.
      const carried = READER_FILTERS.filter((f) => READER_DECISIONS[read][f] === "query");
      expect([...carriedInOrder(read)].sort()).toEqual([...carried].sort());
      // No duplicates in the order: a filter applied twice is a different query.
      expect(new Set(READER_ORDER[read]).size).toBe(READER_ORDER[read].length);
    });
  }
});

describe("the dropped list is derived, and it is the honest one", () => {
  it("pool drops nothing it can carry", () => {
    expect(readerClausePlan("pool", {}).dropped).toEqual([]);
  });

  it("the cheap recent read drops seniority, work model and date", () => {
    // These are the three a degraded page serves without honouring. Naming them here is the difference between a
    // fallback that knows what it gave up and one that silently answers a different question.
    expect(readerClausePlan("cheap", {}).dropped).toEqual(["seniority", "work_model", "date"]);
  });

  it("the deadline fallback drops work model and date, and names job type and seniority when it has no clause", () => {
    expect(readerClausePlan("deadline", {}).dropped).toEqual(["work_model", "date"]);
    expect(readerClausePlan("deadline", {}, { job_type: "dropped", seniority: "dropped" }).dropped).toEqual([
      "job_type",
      "seniority",
      "work_model",
      "date",
    ]);
  });
});

describe("the plan applies clauses in the read's own order", () => {
  const recorder = () => {
    const seen: ReaderFilter[] = [];
    const step = (filter: ReaderFilter) => (q: any) => {
      seen.push(filter);
      return q;
    };
    const steps: Partial<Record<ReaderFilter, (q: any) => any>> = {};
    for (const filter of READER_FILTERS) steps[filter] = step(filter);
    return { seen, steps };
  };

  for (const read of READS) {
    it(`${read}: the appliers run in READER_ORDER`, () => {
      const { seen, steps } = recorder();
      applyReaderClauses({}, readerClausePlan(read, steps));
      expect(seen).toEqual(carriedInOrder(read));
    });
  }

  it("a filter the reader did not set contributes no step", () => {
    const plan = readerClausePlan("cheap", { location: (q: any) => q });
    expect(plan.steps.map((s) => s.filter)).toEqual(["location"]);
    // ...and it is not reported as dropped either: the reader never asked for it.
    expect(plan.dropped).not.toContain("location");
  });

  it("an inserted condition runs before the filter it is anchored to", () => {
    const seen: string[] = [];
    const plan = readerClausePlan("cheap", {
      category: (q: any) => (seen.push("category"), q),
      eligibility: (q: any) => (seen.push("eligibility"), q),
    });
    applyReaderClauses({}, plan, { category: (q: any) => (seen.push("is_active"), q) });
    expect(seen).toEqual(["eligibility", "is_active", "category"]);
  });

  it("a filter decided dropped never becomes a clause, even when the caller supplies one", () => {
    // The guard against a read quietly carrying a filter its plan says it drops: the step is not in the plan, so the
    // applier is never run.
    const plan = readerClausePlan("cheap", { seniority: (q: any) => q, work_model: (q: any) => q });
    expect(plan.steps).toEqual([]);
  });
});

describe("the decision table is exhaustive by construction", () => {
  it("every read has a decision for every filter", () => {
    for (const read of READS) {
      expect(Object.keys(READER_DECISIONS[read]).sort()).toEqual([...READER_FILTERS].sort());
    }
  });

  it("only a dropped decision can appear in the dropped list", () => {
    for (const read of READS) {
      for (const filter of readerClausePlan(read, {}).dropped) {
        expect(READER_DECISIONS[read][filter]).toBe<Carry>("dropped");
      }
    }
  });
});
