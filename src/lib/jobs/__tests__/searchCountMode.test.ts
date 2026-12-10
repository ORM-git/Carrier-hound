import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { searchCountMode, searchEstimatedCountEnabled } from "../searchCountMode";

const base = { hasActiveFilter: true, eligibilityActive: false, hasQuery: false, hasUnindexedFilter: false };
describe("search count mode", () => {
  it("flag OFF reproduces the old rule exactly, for every input", () => {
    for (const hasActiveFilter of [true, false]) for (const eligibilityActive of [true, false]) for (const hasQuery of [true, false]) for (const hasUnindexedFilter of [true, false]) {
      const old = hasActiveFilter && !eligibilityActive && !hasQuery ? "exact" : "estimated";
      expect(searchCountMode({ hasActiveFilter, eligibilityActive, hasQuery, hasUnindexedFilter }, false)).toBe(old);
    }
  });
  it("flag ON: every filtered request takes the estimated count, indexed or not", () => {
    expect(searchCountMode(base, true)).toBe("estimated");
  });
  it("flag ON: a filter without a supporting index takes the estimated count", () => {
    expect(searchCountMode({ ...base, hasUnindexedFilter: true }, true)).toBe("estimated");
  });
  it("flag ON never makes an already-estimated request exact", () => {
    expect(searchCountMode({ ...base, hasQuery: true }, true)).toBe("estimated");
    expect(searchCountMode({ ...base, hasActiveFilter: false }, true)).toBe("estimated");
  });
  it("only the literal string true enables it", () => {
    expect(searchEstimatedCountEnabled("true")).toBe(true);
    for (const v of ["TRUE", "1", "", undefined, null]) expect(searchEstimatedCountEnabled(v as any)).toBe(false);
  });
  it("the route calls the helper", () => {
    const src = readFileSync(new URL("../../../app/api/jobs/search/route.ts", import.meta.url), "utf8");
    expect(src).toMatch(/searchCountMode\(/);
  });
});

describe("offset-path hasNextPage guard", () => {
  const src = readFileSync(new URL("../../../app/api/jobs/search/route.ts", import.meta.url), "utf8");
  it("ignores an estimated count for hasNextPage only when the flag is ON", () => {
    expect(src).toMatch(/hasNextPage = \(!\(estimatedCountFlagOn && usedCountMode === "estimated"\) && count \? from \+ rows\.length < count : false\)/);
  });
  it("tracks the 57014 fallback as an estimated count", () => {
    // The re-query runs inside the page-query deadline (#1528), so the call is wrapped. The pin is the same one:
    // the fallback marks the count as estimated AND re-issues the page query in estimated mode, in that order.
    expect(src).toMatch(/usedCountMode = "estimated";\s+const estimatedRetry = await withQueryBudget\(fetchPageRows\("estimated"\)\);/);
  });
});
