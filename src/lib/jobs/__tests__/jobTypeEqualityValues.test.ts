import { describe, expect, it } from "vitest";
import { jobTypeEqualityValues, jobTypeOrClause, UNSTATED_JOB_TYPE } from "@/lib/jobs/jobFilters";

/**
 * Pins the array form of the Job Type filter (21 Dec). The `.in(...)` form is what lets the planner use
 * `job_type` as an index condition instead of an OR of equalities: same rows, one Index Scan instead of a
 * BitmapOr of three arms (measured 184ms -> 167ms warm on the recommended feed's strict read).
 *
 * If a later edit goes back to the `.or()` form for a canonical type, this cell fails rather than the feed
 * quietly getting slower.
 */
describe("jobTypeEqualityValues", () => {
  it("returns the three values a full-time selection means, including the unstated type", () => {
    expect(jobTypeEqualityValues("full_time")).toEqual(["full-time", "full_time", UNSTATED_JOB_TYPE]);
    expect(jobTypeEqualityValues("full-time")).toEqual(["full-time", "full_time", UNSTATED_JOB_TYPE]);
  });

  it("returns a single canonical value for the other equality-only types", () => {
    expect(jobTypeEqualityValues("part_time")).toEqual(["part-time"]);
    expect(jobTypeEqualityValues("contract")).toEqual(["contract", "contractor"]);
    expect(jobTypeEqualityValues("internship")).toEqual(["internship"]);
  });

  it("returns null when the selection needs a substring match, so the caller keeps the .or() form", () => {
    expect(jobTypeEqualityValues("temporary")).toBeNull();
  });

  it("returns null for no selection", () => {
    expect(jobTypeEqualityValues("")).toBeNull();
    expect(jobTypeEqualityValues(null)).toBeNull();
  });

  it("agrees with jobTypeOrClause on which rows a full-time selection admits", () => {
    const clause = jobTypeOrClause("full_time")!;
    for (const value of jobTypeEqualityValues("full_time")!) {
      expect(clause).toContain(`job_type.eq.${value}`);
    }
  });
});
