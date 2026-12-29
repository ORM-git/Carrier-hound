import { describe, expect, it } from "vitest";
import { applySalaryMin, INFERRED_PERIOD_EXCLUSION } from "../minFilter";

/**
 * Owner decision, 12 Dec: a salary whose period was only INFERRED is excluded when a salary filter is applied, rather
 * than compared as if the guess were a fact. The pair matters as much as the exclusion: a row with NO salary at all
 * still passes (unknown is not too low, and 82.5% of active rows carry no salary_min), so this must not become an
 * exclusion of the majority of the feed.
 */
const rec = () => {
  const calls: any[] = [];
  const q: any = new Proxy({}, { get: (_t, k) => (...a: any[]) => { calls.push([k, ...a]); return q; } });
  return { q, calls };
};

/** Does a row survive the comparability group the filter now ANDs in? */
const comparable = (row: { salary_period_inferred: boolean | null }) => {
  const allowed = INFERRED_PERIOD_EXCLUSION.split(",").map((b) => b.split("."));
  return allowed.some(([field, op, value]) =>
    field === "salary_period_inferred" &&
    (op === "is" ? row.salary_period_inferred === null : row.salary_period_inferred === (value === "true"))
  );
};

describe("a salary filter excludes a row whose period was only inferred", () => {
  it("adds the comparability group in both modes", () => {
    for (const mode of [false, true]) {
      const { q, calls } = rec();
      applySalaryMin(q, 50000, mode);
      expect(String(calls[0][1])).toBe(INFERRED_PERIOD_EXCLUSION);
      // OFF emits the comparability group alone (main, 29 Dec 2026: an un-normalised floor narrows nothing);
      // ON adds the converted floor as a second or().
      expect(calls).toHaveLength(mode ? 2 : 1);
    }
  });

  it("drops an inferred-period row", () => {
    expect(comparable({ salary_period_inferred: true })).toBe(false);
  });

  it("keeps a row whose period was stated", () => {
    expect(comparable({ salary_period_inferred: false })).toBe(true);
  });

  it("keeps a row with no salary at all, where the flag is null", () => {
    expect(comparable({ salary_period_inferred: null })).toBe(true);
  });

  it("still keeps unknown salaries inside the floor expression, in the mode that has one", () => {
    const { q, calls } = rec();
    applySalaryMin(q, 50000, true);
    expect(String(calls[1][1]).split(",")).toContain("salary_min.is.null");
  });
});
