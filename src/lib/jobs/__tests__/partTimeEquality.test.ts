import { describe, it, expect } from "vitest";
import { jobTypeOrClause, matchesJobTypeFilter } from "../jobFilters";

describe("Part-time filter is an equality on the canonical value", () => {
  it("emits job_type.eq.part-time and no ilike", () => {
    expect(jobTypeOrClause("part-time")).toBe("job_type.eq.part-time");
    expect(jobTypeOrClause("Part-time")).toBe("job_type.eq.part-time");
    expect(jobTypeOrClause("part-time")).not.toMatch(/ilike/);
  });
  it("multi-select keeps the other types unchanged", () => {
    expect(jobTypeOrClause("part-time,contract")).toBe("job_type.eq.part-time,job_type.ilike.%contract%,job_type.eq.contractor");
    expect(jobTypeOrClause("full-time")).toBe("job_type.ilike.%full%,job_type.eq.full-time,job_type.eq.full_time");
  });
  it("client mirror still matches part-time and never matches other types", () => {
    expect(matchesJobTypeFilter("part-time", "part-time")).toBe(true);
    expect(matchesJobTypeFilter("full-time", "part-time")).toBe(false);
    expect(matchesJobTypeFilter(null, "part-time")).toBe(false);
  });
});
