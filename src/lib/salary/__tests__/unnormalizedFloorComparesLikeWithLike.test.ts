import { describe, expect, it } from "vitest";
import { applySalaryMin, INFERRED_PERIOD_EXCLUSION } from "../minFilter";

/**
 * Codex review, 29 Dec 2026, verified true: with SALARY_MIN_NORMALIZED_ENABLED off the filter compared
 * `salary_min >= value` with no currency and no pay period, so an INR 12L/yr row passed a $50k floor and a USD
 * 4k/month row failed it.
 *
 * The first attempt at a fix guarded the floor with the row's own currency and period, which EXCLUDED every row that
 * was not already in the floor's unit - an Indian reader with a floor would have lost the Indian corpus. That is worse
 * than the bug. The behaviour now, decided by main on 29 Dec: **with normalisation off a floor narrows nothing** - no
 * row is compared, every row is kept, and the route's `x-cm-salary-floor: unapplied` disclosure carries the fact.
 * Comparing units without converting them cannot be made correct, so it is not attempted.
 *
 * These cells feed ACTUAL ROWS through the emitted clause and evaluate them, rather than asserting on a string: the
 * guard that was wrong passed every string assertion it had.
 *
 * Mutation: put any floor clause back on the un-normalised path (bare or guarded) -> "keeps a row the floor cannot
 * compare" and "narrows nothing" red.
 */
type Row = {
  salary_min: number | null;
  currency?: string | null;
  salary_period?: string | null;
  salary_period_inferred?: boolean | null;
};

/** The emitted clause is an or-list of `field.op.value` predicates; evaluate it against a row. */
function survives(clause: string, row: Row): boolean {
  return clause.split(",").some((pred) => {
    const [field, op, value] = pred.split(".");
    const actual = (row as any)[field];
    if (op === "is") return value === "null" ? actual === null : String(actual) === value;
    if (op === "eq") return String(actual) === value;
    if (op === "gte") return typeof actual === "number" && actual >= Number(value);
    throw new Error(`evaluator does not understand ${pred}`);
  });
}

const rec = () => {
  const calls: any[] = [];
  const q: any = new Proxy({}, { get: (_t, k) => (...a: any[]) => { calls.push([k, ...a]); return q; } });
  return { q, calls };
};
const clauseFor = (normalized: boolean, minVal = 50000) => {
  const { q, calls } = rec();
  applySalaryMin(q, minVal, normalized);
  // The floor clause is the second or() in the normalised mode, and there is none in the un-normalised one.
  return { calls, floor: calls.length > 1 ? String(calls[1][1]) : null };
};

describe("a salary floor with normalisation off narrows nothing", () => {
  it("keeps a row the floor cannot compare - the INR row that started this", () => {
    const { floor } = clauseFor(false);
    expect(floor, "an un-normalised floor must not emit a comparison at all").toBeNull();
    // With no floor clause the row is decided by the comparability group alone.
    const { calls } = clauseFor(false);
    expect(survives(String(calls[0][1]), { salary_min: 1_200_000, currency: "INR", salary_period: "yearly", salary_period_inferred: false })).toBe(true);
  });

  it("keeps a USD row that is below the floor, and a monthly one, and one with no salary", () => {
    const { calls } = clauseFor(false);
    const clause = String(calls[0][1]);
    for (const row of [
      { salary_min: 1000, currency: "USD", salary_period: "yearly", salary_period_inferred: false },
      { salary_min: 4000, currency: "USD", salary_period: "monthly", salary_period_inferred: false },
      { salary_min: null, currency: "INR", salary_period: null, salary_period_inferred: null },
    ] as Row[]) {
      expect(survives(clause, row), JSON.stringify(row)).toBe(true);
    }
  });

  it("still excludes a row whose pay period was only inferred, which is the one exclusion both modes share", () => {
    const { calls } = clauseFor(false);
    const clause = String(calls[0][1]);
    expect(clause).toBe(INFERRED_PERIOD_EXCLUSION);
    expect(survives(clause, { salary_min: 1000, currency: "USD", salary_period: "yearly", salary_period_inferred: true })).toBe(false);
  });

  it("the normalised mode still compares, so this change did not disarm the flag", () => {
    const { floor } = clauseFor(true);
    expect(floor).toContain("salary_min.is.null");
    expect(floor).toContain("salary_min.gte.");
  });
});
