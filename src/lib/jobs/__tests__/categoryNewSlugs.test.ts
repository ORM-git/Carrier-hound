import { describe, it, expect } from "vitest";
import { applySearchFilters } from "../searchFilters";

// Records PostgREST-style calls so we can assert which filter a category slug applies.
function mockQuery() {
  const calls: Array<[string, ...unknown[]]> = [];
  const q: Record<string, unknown> = {};
  for (const m of ["or", "eq", "in", "not", "filter", "gte", "lte", "ilike", "order", "range", "limit"]) {
    q[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return q;
    };
  }
  return { q, calls };
}

const baseCtx = {
  category: "", remoteOnly: false, countryCodeParam: "", locationParam: "", jobTypeParam: "",
  levelParam: "", experienceParam: "", workModelParam: "", dateParam: "",
  feedConstraints: { excludedTitles: [], includedCompanies: [], excludedCompanies: [] }, requiredYears: null, companyParam: "", salaryMinParam: "", sourceTypeParam: "",
  hasServiceKey: false, cleanQuery: "",
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any;

describe("category filter: new canonical slugs", () => {
  it("'other' uses an exact category match and never a title ilike (Mother/Brother over-match)", () => {
    const { q, calls } = mockQuery();
    applySearchFilters(q, { ...baseCtx, category: "other" });
    expect(calls).toContainEqual(["eq", "category", "other"]);
    const ors = calls.filter(([m]) => m === "or").map(([, clause]) => String(clause));
    expect(ors.some((c) => c.includes("%other%"))).toBe(false);
  });

  it.each(["education", "logistics", "construction-trades", "hospitality", "retail"])(
    "'%s' applies an exact category.eq branch",
    (slug) => {
      const { q, calls } = mockQuery();
      applySearchFilters(q, { ...baseCtx, category: slug });
      const ors = calls.filter(([m]) => m === "or").map(([, clause]) => String(clause));
      expect(ors.some((c) => c.includes(`category.eq.${slug}`))).toBe(true);
    }
  );
});
