// A Full-time filter means "typed full-time or unstated" (owner, 19 Dec, via main).
// ---------------------------------------------------------------------------------------------------
import { describe, expect, it } from "vitest";
import { UNSTATED_JOB_TYPE, jobTypeOrClause, matchesJobTypeFilter } from "@/lib/jobs/jobFilters";

describe("the unstated job type", () => {
  it("is admitted by a Full-time selection and by nothing else", () => {
    // 450,022 of 744,919 active rows carry the literal 'job' - 60.4% of the corpus, from every ATS adapter, because it
    // is what they write when a posting states no type. A Full-time filter that excludes them hides roles that are
    // overwhelmingly full-time.
    expect(UNSTATED_JOB_TYPE).toBe("job");
    expect(jobTypeOrClause("full-time")).toContain(`job_type.eq.${UNSTATED_JOB_TYPE}`);
    expect(jobTypeOrClause("full-time,contract")).toContain(`job_type.eq.${UNSTATED_JOB_TYPE}`);
    // Every other selection still means exactly what it says. This is the cost of the widening, written down: a
    // genuinely part-time role stored as 'job' does not appear under a part-time filter.
    for (const value of ["part-time", "contract", "internship"]) {
      expect(jobTypeOrClause(value), `${value} must not admit unstated rows`).not.toContain(`job_type.eq.${UNSTATED_JOB_TYPE}`);
    }
    expect(jobTypeOrClause(null)).toBeNull();
  });

  it("is admitted by the client mirror too, so the page does not hide what the server returned", () => {
    // The failure this prevents: the server returns an unstated row under a Full-time filter and the page's own filter
    // drops it again, so the row exists in the payload and never reaches a card.
    expect(matchesJobTypeFilter("job", "full-time")).toBe(true);
    expect(matchesJobTypeFilter("job", "part-time")).toBe(false);
    expect(matchesJobTypeFilter("job", "contract")).toBe(false);
    expect(matchesJobTypeFilter("job", null)).toBe(true);
    expect(matchesJobTypeFilter("full-time", "full-time")).toBe(true);
    expect(matchesJobTypeFilter("part-time", "full-time")).toBe(false);
  });
});
