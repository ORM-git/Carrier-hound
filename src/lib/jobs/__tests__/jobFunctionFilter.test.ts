import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { jobFunctionOrExpression, jobMatchesFunction, parseFunctionTokens, EXTRA_FUNCTION_SLUGS } from "../jobFunctionFilter";
import { parseYearsBands, yearsBandsOrExpression } from "../yearsBands";
import { categoryFallbackOrClause } from "../categoryTitleFallback";

const m = (title: string, raw: string, category: string | null = null) => jobMatchesFunction({ title, category }, raw);

describe("job function v2", () => {
  it("hr no longer matches substrings like Three, Shrink, Chrome", () => {
    for (const t of ["Three.js Frontend Developer", "Shrink Wrap Operator", "Chrome Extension Engineer", "Thrive Lead"]) expect(m(t, "hr")).toBe(false);
  });
  it("hr still matches real HR roles, by title or category", () => {
    expect(m("HR Business Partner", "hr")).toBe(true);
    expect(m("Senior Recruiter", "hr")).toBe(true);
    expect(m("Talent Acquisition Lead", "hr")).toBe(true);
    expect(m("Coordinator", "hr", "hr")).toBe(true);
  });
  it("multi-select is an OR", () => {
    const raw = "hr,legal";
    expect(m("HR Manager", raw)).toBe(true);
    expect(m("Paralegal", raw)).toBe(true);
    expect(m("Backend Engineer", raw)).toBe(false);
  });
  it("bar slugs resolve (software-engineering, customer-success, ai-data-science)", () => {
    expect(m("Backend Developer", "software-engineering", "software")).toBe(true);
    expect(m("Customer Success Manager", "customer-success")).toBe(true);
    expect(m("Data Scientist", "ai-data-science")).toBe(true);
  });
  it("the six extra functions exist and match by title phrase", () => {
    expect(EXTRA_FUNCTION_SLUGS.sort()).toEqual(["client-success", "consulting", "electrical-engineering", "executive-admin", "hardware-embedded", "strategy-management"]);
    expect(m("Management Consultant", "consulting")).toBe(true);
    expect(m("Embedded Firmware Engineer", "hardware-embedded")).toBe(true);
    expect(m("Electrical Design Engineer", "electrical-engineering")).toBe(true);
    expect(m("Executive Assistant to the CEO", "executive-admin")).toBe(true);
    expect(m("Client Success Associate", "client-success")).toBe(true);
    expect(m("Strategy Lead", "strategy-management")).toBe(true);
    expect(m("Pastry Chef", "consulting")).toBe(false);
  });
  it("customer-support matches the function, not the words support and customer", () => {
    // Sweep of 11 Dec: the bare-word hints returned 7 customer-support rows out of 25 (8 other, 5 sales, 2 ai).
    expect(m("Technical Support Engineer", "customer-support")).toBe(true);
    expect(m("Customer Service Representative", "customer-support")).toBe(true);
    expect(m("Help Desk Analyst", "customer-support")).toBe(true);
    expect(m("Contact Center Team Lead", "customer-support")).toBe(true);
    expect(m("Large Customer Sales Manager", "customer-support")).toBe(false);
    expect(m("Legal Counsel (Korean Speaking)", "customer-support")).toBe(false);
    // QA, 11 Dec: tightening the list dropped four genuine roles the loose predicate matched. Phrase-level hints put
    // them back without returning to the bare words that caused the false positives above.
    expect(m("Support Analyst", "customer-support")).toBe(true);
    expect(m("Support Manager", "customer-support")).toBe(true);
    expect(m("Desktop Support Technician", "customer-support")).toBe(true);
    expect(m("Customer Success Manager", "customer-support")).toBe(true);
    expect(m("Customer Success Manager", "customer-success")).toBe(true);
    const expr = jobFunctionOrExpression("customer-support")!;
    expect(expr).not.toContain("title.ilike.%support%");
    expect(expr).not.toContain("title.ilike.%customer%");
  });
  it("short hints are whole-word: ai, ops, ui", () => {
    expect(m("Maintenance Technician", "ai-ml")).toBe(false);
    expect(m("AI Engineer", "ai-ml")).toBe(true);
    expect(m("Workshops Coordinator", "operations")).toBe(false);
    expect(m("Ops Manager", "operations")).toBe(true);
  });
  it("tokens are cleaned: no operators or injection reach the expression", () => {
    expect(parseFunctionTokens("HR & People, a),b(c, ALL ,")).toEqual(["hr-and-people", "a", "bc"]);
    const e = jobFunctionOrExpression("x),category.eq.admin");
    expect(e).not.toContain("admin),");
    expect(jobFunctionOrExpression("")).toBeNull();
    expect(jobFunctionOrExpression("all")).toBeNull();
  });
  it("no emitted clause has ( or ) in a value (only category.in.(...) lists), no quotes, no stray operators", () => {
    const slugs = ["hr", "ai-ml", "ops", "operations", "design", "software-engineering", "customer-success", "ai-data-science", "tech", "trending", "weird-thing", ...EXTRA_FUNCTION_SLUGS];
    for (const raw of [...slugs, slugs.join(",")]) {
      const expr = jobFunctionOrExpression(raw)!;
      expect(expr).toBeTruthy();
      const top: string[] = [];
      let depth = 0, cur = "";
      for (const ch of expr) { if (ch === "(") depth++; if (ch === ")") depth--; if (ch === "," && depth === 0) { top.push(cur); cur = ""; } else cur += ch; }
      top.push(cur);
      for (const c of top) {
        if (c.startsWith("category.in.(")) { expect(c).toMatch(/^category\.in\.\([a-z0-9,-]+\)$/); continue; }
        expect(c).toMatch(/^(category\.eq\.[a-z0-9-]+|title\.ilike\.%[a-z0-9 -]+%|title\.imatch\.\\y[a-z0-9 ]+\\y)$/);
        expect(c).not.toMatch(/[()"]/);
      }
    }
  });
  it("every value the filters-parity picker submits resolves to category values plus hints (no unknown-token fallback)", () => {
    // Values from JOB_FUNCTION_VALUES and JOB_FUNCTION_VALUE_LABELS in src/lib/jobs/jobFunctions.ts (filters-parity patch, 5 Dec).
    const submitted = ["engineering", "ai", "data", "cyber-security", "marketing", "finance", "product", "design", "healthcare", "hr", "legal", "sales", "operations", "customer-support", "devops", "qa-testing"];
    for (const v of submitted) {
      const expr = jobFunctionOrExpression(v)!;
      expect(expr, v).toContain("category.in.(");
      expect(expr, v).not.toContain(`category.eq.${v}`);
    }
    expect(m("Backend Engineer", "engineering", "software")).toBe(true);
    expect(m("Machine Learning Engineer", "ai")).toBe(true);
    expect(m("Account Executive", "sales")).toBe(true);
    expect(m("Security Engineer", "cyber-security")).toBe(true);
    expect(m("Warehouse Operations Lead", "operations")).toBe(true);
  });
  it("the owner's six extra categories resolve in both paths, never through the unknown-token fallback", () => {
    // Owner, 8 Dec "option a": Education, Logistics, Construction & Skilled Trades, Hospitality, Retail, Other.
    for (const v of ["education", "logistics", "construction-trades", "hospitality", "retail", "other"]) {
      const expr = jobFunctionOrExpression(v)!;
      expect(expr, v).toContain("category.in.(");
      expect(expr, v).not.toContain(`category.eq.${v}`);
      // flag OFF: the legacy branch has an explicit case (applyCategoryFallback) or an exact equality.
      const fallback = categoryFallbackOrClause(v);
      if (v === "other") expect(fallback).toBeNull();
      else expect(fallback, v).toContain(`category.eq.${v}`);
    }
  });

  it("route: flag OFF keeps the old branches, flag ON goes through the helper", () => {
    const s = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(s).toContain("if (jobFunctionExpr) {\n        query = query.or(jobFunctionExpr);\n      } else if (category && category !== \"all\") {");
    expect(s).toContain('category.ilike.%${c}%,title.ilike.%${c}%'); // old default branch untouched
    expect(s).toContain("jobFunctionFilterEnabled(getRuntimeEnv(JOB_FUNCTION_FILTER_FLAG, cfEnv))");
  });
});

describe("experience bands", () => {
  it("parses only known tokens", () => expect(parseYearsBands("1-3, 5-8,bogus,8+,1-3")).toEqual(["1-3", "5-8", "8+"]));
  it("builds one or() of overlap clauses", () => {
    expect(yearsBandsOrExpression(["1-3", "8+"])).toBe(
      "and(or(min_experience_years.is.null,min_experience_years.lte.3),or(max_experience_years.is.null,max_experience_years.gte.1)),and(or(max_experience_years.is.null,max_experience_years.gte.8))"
    );
    expect(yearsBandsOrExpression([])).toBeNull();
  });
  it("route: gated by flag, 503 without service key, counted as an active filter", () => {
    const s = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(s).toContain("experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))");
    expect(s).toContain("if (yearsBandsExpr && !hasServiceKey)");
    expect(s).toContain("Boolean(yearsBandsExpr) ||");
  });
});
