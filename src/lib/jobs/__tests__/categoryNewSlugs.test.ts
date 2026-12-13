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

  // Owner, 11 Dec: six live chips had no branch and fell to `category.ilike.%slug%,title.ilike.%slug%`, a raw
  // substring with no word boundary ("Christian" was hr, "production" was product). They were then bridged with a
  // title term list, and on 12 Dec that bridge turned out to be what padded a page with other categories' rows: the
  // chip counts come from the stored value, so a title match made the page and the count disagree.
  //
  // The default is now the exact category - one `in` over the values the chip covers, no title term - for the six
  // slugs that had a list and the five that were exact before. The raw substring is still gone, which is what this
  // file was written for. The term lists themselves are pinned in categorySpecAgreement.test.ts, which asks for them
  // explicitly, so the bridge stays tested even while it is off.
  it.each(["marketing", "sales", "finance", "product", "design", "hr", "education", "logistics", "construction-trades", "hospitality", "retail"])(
    "'%s' filters on its own category values and never on a title term",
    (slug) => {
      const { q, calls } = mockQuery();
      applySearchFilters(q, { ...baseCtx, category: slug });
      const inCalls = calls.filter(([m]) => m === "in");
      expect(inCalls.length, slug).toBeGreaterThan(0);
      expect(inCalls[0][2] as string[], slug).toContain(slug);
      const ors = calls.filter(([m]) => m === "or").map(([, clause]) => String(clause));
      expect(ors.some((c) => c.includes("title.imatch.")), slug).toBe(false);
      expect(ors.some((c) => c.includes(`category.ilike.%${slug}%`)), slug).toBe(false);
    },
  );
});
