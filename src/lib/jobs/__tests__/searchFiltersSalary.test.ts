import { describe, it, expect } from "vitest";
import { applySearchFilters, type SearchFilterCtx } from "@/lib/jobs/searchFilters";

// The search path builds its own salary clause, separate from applySalaryMin. Nothing else pinned it, so a change
// that dropped the floor here would answer every job on /api/jobs/search while the feed still filtered, and no
// test would notice. Both directions are asserted for that reason.

const ctx = (salaryMinParam: string): SearchFilterCtx => ({
  category: "", remoteOnly: false, countryCodeParam: "", locationParam: "", jobTypeParam: "",
  levelParam: "", experienceParam: "", workModelParam: "", dateParam: "",
  feedConstraints: { excludedTitles: [], includedCompanies: [], excludedCompanies: [] }, requiredYears: null, companyParam: "", salaryMinParam,
  sourceTypeParam: "", hasServiceKey: true, cleanQuery: "",
});

function recorder() {
  const calls: any[] = [];
  const q: any = new Proxy({}, { get: (_t, k) => (...a: any[]) => { calls.push([k, ...a]); return q; } });
  return { q, calls };
}

function salaryClause(calls: any[]): string | null {
  const ors = calls.filter((c) => c[0] === "or").map((c) => String(c[1])).filter((e) => e.includes("salary_min"));
  return ors.length ? ors[ors.length - 1] : null;
}

/** PostgREST semantics of the emitted clause: unknown (null) is kept; a stated value must clear the floor. */
function keeps(clause: string, salaryMin: number | null): boolean {
  if (clause.split(",").includes("salary_min.is.null") && salaryMin === null) return true;
  const floor = clause.match(/salary_min\.gte\.([\d.]+)/);
  if (!floor) return false;
  return salaryMin !== null && salaryMin >= Number(floor[1]);
}

describe("search path: a job with no salary recorded is unknown, not too low", () => {
  it("emits one or() carrying both the null branch and the floor", () => {
    const { q, calls } = recorder();
    applySearchFilters(q, ctx("50000"));
    const clause = salaryClause(calls);
    expect(clause).toBeTruthy();
    expect(clause!).toContain("salary_min.is.null");
    expect(clause!).toContain("salary_min.gte.50000");
  });

  it("a job with no salary recorded survives the search salary filter", () => {
    const { q, calls } = recorder();
    applySearchFilters(q, ctx("50000"));
    expect(keeps(salaryClause(calls)!, null)).toBe(true);
  });

  it("a job whose salary is stated but below the floor is still excluded", () => {
    const { q, calls } = recorder();
    applySearchFilters(q, ctx("50000"));
    const clause = salaryClause(calls)!;
    expect(keeps(clause, 49000)).toBe(false);
    expect(keeps(clause, 50000)).toBe(true);
    expect(keeps(clause, 60000)).toBe(true);
  });

  it("no floor: no salary clause is emitted at all", () => {
    const { q, calls } = recorder();
    applySearchFilters(q, ctx(""));
    expect(salaryClause(calls)).toBeNull();
  });
});
