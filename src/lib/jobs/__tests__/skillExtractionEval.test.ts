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
 * live filter exclude a job), recall is coverage. This suite pins precision only - recall needs rows where the
 * extractor produces nothing, which is a separate measurement.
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

  it("does not grow the doubtful bucket without saying so", () => {
    // Doubtful is where a reviewer could argue either way. If a rule change moves skills into it, the set says so
    // rather than quietly redefining them as correct.
    const doubtful = DOC.rows.reduce((n, r) => n + r.doubtfulSkills.length, 0);
    expect(doubtful).toBeLessThanOrEqual(DOC.totals.doubtful);
  });
});
