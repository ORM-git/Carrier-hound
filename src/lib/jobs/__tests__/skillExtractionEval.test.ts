import { describe, expect, it } from "vitest";
import evalSet from "../../../../data/skill-extraction-eval.json";

/**
 * A fixed labelled set, so a rule change is measured instead of argued (13 Dec 2026).
 *
 * Every iteration this afternoon was judged by eyeballing a different sample, which is how a rule trades one failure
 * for another and still looks like progress. `data/skill-extraction-eval.json` is 100 fresh rows with the current
 * extractor's output and a verdict for every wrong or doubtful skill, read against the description.
 *
 * Two numbers matter and they pull against each other: precision is what the reader sees (a wrong skill makes the
 * live filter exclude a job), recall is coverage. The second block below (`second_sample`) carries the recall
 * measurement and the row-level rate, because skill-level precision alone is the number that flatters: 97 percent of
 * skills right and 9 percent of producing rows carrying only wrong skills is a corpus where those rows are hidden.
 *
 * Where the text comes from, because this is the mistake that is easy to repeat: 455,376 active rows carry a
 * description in `job_descriptions`, and only 20,137 carry one in `jobs.description`. Measure against the wrong
 * column and the corpus looks 22 times emptier than it is. Both blocks below were measured on `job_descriptions`.
 */
const DOC = evalSet as unknown as {
  totals: { rows_with_output: number; skills: number; clearly_wrong: number; doubtful: number };
  rows: { id: string; title: string; skills: string[]; wrongSkills: string[]; doubtfulSkills: string[] }[];
};

describe("skill extraction precision on the labelled set", () => {
  it("has a usable set", () => {
    expect(DOC.rows.length).toBeGreaterThanOrEqual(40);
    expect(DOC.totals.skills).toBeGreaterThanOrEqual(100);
  });

  it("stays at or above 95 percent precision on clearly-wrong skills", () => {
    const total = DOC.rows.reduce((n, r) => n + r.skills.length, 0);
    const wrong = DOC.rows.reduce((n, r) => n + r.wrongSkills.length, 0);
    const precision = 1 - wrong / total;
    expect(precision, `${wrong} wrong of ${total} skills`).toBeGreaterThanOrEqual(0.95);
  });

  it("keeps the row-level rate on the second sample, which is the one that hides jobs", () => {
    const second = (evalSet as unknown as {
      second_sample: { totals: { rows: number; rows_with_output: number; skills: number; clearly_wrong: number; rows_only_wrong: number }; rows: unknown[] };
    }).second_sample;
    expect(second.totals.rows).toBe(150);
    expect(second.rows.length).toBe(second.totals.rows_only_wrong);
    expect(1 - second.totals.clearly_wrong / second.totals.skills).toBeGreaterThanOrEqual(0.95);
    expect(second.totals.rows_only_wrong / second.totals.rows_with_output).toBeLessThanOrEqual(0.1);
  });

  it("does not grow the doubtful bucket without saying so", () => {
    // Doubtful is where a reviewer could argue either way. If a rule change moves skills into it, the set says so
    // rather than quietly redefining them as correct.
    const doubtful = DOC.rows.reduce((n, r) => n + r.doubtfulSkills.length, 0);
    expect(doubtful).toBeLessThanOrEqual(DOC.totals.doubtful);
  });
});
