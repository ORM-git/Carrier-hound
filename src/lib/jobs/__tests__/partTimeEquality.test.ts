import { describe, it, expect } from "vitest";
import { jobTypeOrClause, matchesJobTypeFilter } from "../jobFilters";

describe("Canonical job types filter by equality", () => {
  it("emits job_type.eq.part-time and no ilike", () => {
    expect(jobTypeOrClause("part-time")).toBe("job_type.eq.part-time");
    expect(jobTypeOrClause("Part-time")).toBe("job_type.eq.part-time");
    expect(jobTypeOrClause("part-time")).not.toMatch(/ilike/);
  });
  it("multi-select keeps the other types unchanged", () => {
    expect(jobTypeOrClause("part-time,contract")).toBe("job_type.eq.part-time,job_type.eq.contract,job_type.eq.contractor");
    expect(jobTypeOrClause("full-time")).toBe("job_type.eq.full-time,job_type.eq.full_time");
  });
  it("every canonical type filters by equality, never ilike", () => {
    for (const v of ["full-time", "part-time", "contract", "internship"]) expect(jobTypeOrClause(v)).not.toMatch(/ilike/);
    expect(jobTypeOrClause("internship")).toBe("job_type.eq.internship");
    expect(jobTypeOrClause("contract")).toBe("job_type.eq.contract,job_type.eq.contractor");
  });
  it("client mirror still matches part-time and never matches other types", () => {
    expect(matchesJobTypeFilter("part-time", "part-time")).toBe(true);
    expect(matchesJobTypeFilter("full-time", "part-time")).toBe(false);
    expect(matchesJobTypeFilter(null, "part-time")).toBe(false);
  });
});
