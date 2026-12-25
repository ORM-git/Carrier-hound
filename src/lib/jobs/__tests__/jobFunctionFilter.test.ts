import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { jobFunctionFilterEnabled, jobFunctionOrExpression, jobMatchesFunction, parseFunctionTokens, EXTRA_FUNCTION_SLUGS } from "../jobFunctionFilter";
import { parseYearsBands, yearsBandsOrExpression } from "../yearsBands";
import { categoryFallbackOrClause } from "../categoryTitleFallback";

const m = (title: string, raw: string, category: string | null = null) => jobMatchesFunction({ title, category }, raw);

describe("job function v2", () => {
  it("hr no longer matches substrings like Three, Shrink, Chrome", () => {
    for (const t of ["Three.js Frontend Developer", "Shrink Wrap Operator", "Chrome Extension Engineer", "Thrive Lead"]) expect(m(t, "hr")).toBe(false);
  });
  it("hr still matches real HR roles, by their stored category", () => {
    // 12 Dec: the chip is the stored category. These titles used to match by their words alone; a row is in hr
    // because the ingest filed it there, and a title is not evidence of a category any more.
    expect(m("HR Business Partner", "hr", "hr")).toBe(true);
    expect(m("Senior Recruiter", "hr", "hr")).toBe(true);
    expect(m("Talent Acquisition Lead", "hr", "hr")).toBe(true);
    expect(m("Coordinator", "hr", "hr")).toBe(true);
    expect(m("Senior Recruiter", "hr", "sales")).toBe(false);
    expect(m("Talent Acquisition Lead", "hr")).toBe(false);
  });
  it("multi-select is an OR", () => {
    const raw = "hr,legal";
    expect(m("HR Manager", raw, "hr")).toBe(true);
    expect(m("Paralegal", raw, "legal")).toBe(true);
    expect(m("Backend Engineer", raw, "engineering")).toBe(false);
  });
  it("bar slugs resolve (software-engineering, customer-success, ai-data-science)", () => {
    expect(m("Backend Developer", "software-engineering", "software")).toBe(true);
    expect(m("Customer Success Manager", "customer-success", "customer-support")).toBe(true);
    expect(m("Data Scientist", "ai-data-science", "data")).toBe(true);
    expect(m("Data Scientist", "ai-data-science", "sales")).toBe(false);
  });
  it("the phrase-only functions exist and match by title phrase", () => {
    // Eight, not six: cyber-security and mobile-dev are canonical slugs whose values are not stored yet, so a title
    // phrase is the only way to answer them. Without that, the Cyber Security pill and every category=mobile-dev
    // link would return nothing after the hints came off the other slugs.
    expect(EXTRA_FUNCTION_SLUGS.sort()).toEqual(["client-success", "consulting", "cyber-security", "electrical-engineering", "executive-admin", "hardware-embedded", "mobile-dev", "strategy-management"]);
    expect(m("Management Consultant", "consulting")).toBe(true);
    expect(m("Embedded Firmware Engineer", "hardware-embedded")).toBe(true);
    expect(m("Electrical Design Engineer", "electrical-engineering")).toBe(true);
    expect(m("Executive Assistant to the CEO", "executive-admin")).toBe(true);
    expect(m("Client Success Associate", "client-success")).toBe(true);
    expect(m("Strategy Lead", "strategy-management")).toBe(true);
    expect(m("Pastry Chef", "consulting")).toBe(false);
    // The two canonical slugs with no stored value keep their chips populated by phrase.
    expect(m("Security Operations Engineer", "cyber-security")).toBe(true);
    expect(m("Cyber Security Analyst", "cyber-security")).toBe(true);
    expect(m("iOS Engineer", "mobile-dev")).toBe(true);
    expect(m("Android Developer", "mobile-dev")).toBe(true);
    expect(m("Pastry Chef", "cyber-security")).toBe(false);
    expect(m("Pastry Chef", "mobile-dev")).toBe(false);
    // And they are phrase-only: no stored category value exists for either, so no category clause is built.
    for (const slug of ["cyber-security", "mobile-dev"]) {
      const expr = jobFunctionOrExpression(slug)!;
      expect(expr, slug).toContain("title.");
      expect(expr, slug).not.toContain("category.in.(");
    }
  });
  it("a title word no longer decides the chip; the stored category does", () => {
    // This test used to prove the short hints were whole-word ("AI" yes, "Maintenance" no). The hints are gone from
    // this path, so what it pins now is the stronger rule: none of these titles matches on its words, and each
    // matches when the row is stored in the chip.
    expect(m("AI Engineer", "ai-ml")).toBe(false);
    expect(m("AI Engineer", "ai-ml", "ai")).toBe(true);
    expect(m("Ops Manager", "operations")).toBe(false);
    expect(m("Ops Manager", "operations", "operations")).toBe(true);
    expect(m("Maintenance Technician", "ai-ml")).toBe(false);
    expect(m("Workshops Coordinator", "operations")).toBe(false);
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
        // 22 Dec 2026: the title hints are folded into at most two predicates (`title.imatch.(a|b)` and
        // `title.imatch.\y(a|b)\y`), so a value may now carry an alternation's parentheses. What this guard is for is
        // unchanged and still enforced below: no user text, no quote, no comma inside a value.
        expect(c).toMatch(/^(category\.eq\.[a-z0-9-]+|title\.ilike\.%[a-z0-9 -]+%|title\.imatch\.\\y[a-z0-9 ]+\\y|title\.imatch\.\([a-z0-9 |]+\)|title\.imatch\.\\y\([a-z0-9 |]+\)\\y)$/);
        expect(c).not.toMatch(/"/);
        // Reviewer's addition (22 Dec): the comma is what separates one predicate from the next in `or=(...)`, and after
        // the alternation was admitted it is excluded only by the character classes above admitting none. That is an
        // accident waiting for a widened class, so the guarantee gets its own assertion rather than riding on the
        // allowlist. Not the lane's change: added by review, as the test the fold had to keep.
        expect(c).not.toMatch(/,/);
      }
    }
  });
  it("every value the filters-parity picker submits resolves to category values plus hints (no unknown-token fallback)", () => {
    // Values from JOB_FUNCTION_VALUES and JOB_FUNCTION_VALUE_LABELS in src/lib/jobs/jobFunctions.ts (filters-parity patch, 5 Dec).
    // cyber-security is deliberately not in this list: it has no stored value, so it is answered by its phrase list
    // (asserted above and again below) and cannot resolve to category values until the data has them.
    const submitted = ["engineering", "ai", "data", "marketing", "finance", "product", "design", "healthcare", "hr", "legal", "sales", "operations", "customer-support", "devops", "qa-testing"];
    for (const v of submitted) {
      const expr = jobFunctionOrExpression(v)!;
      expect(expr, v).toContain("category.in.(");
      expect(expr, v).not.toContain(`category.eq.${v}`);
    }
    const phraseOnly = jobFunctionOrExpression("cyber-security")!;
    // Folded into one alternation on 22 Dec 2026; the same two hints, one predicate.
    expect(phraseOnly).toContain("title.imatch.(security|cyber)");
    expect(phraseOnly).not.toContain("category.eq.cyber-security");
    expect(m("Backend Engineer", "engineering", "software")).toBe(true);
    expect(m("Machine Learning Engineer", "ai", "ai")).toBe(true);
    expect(m("Account Executive", "sales", "sales")).toBe(true);
    expect(m("Security Engineer", "cyber-security")).toBe(true); // by phrase: no stored security value exists yet
    expect(m("Warehouse Operations Lead", "operations", "operations")).toBe(true);
  });
  it("the owner's six extra categories resolve in both paths, never through the unknown-token fallback", () => {
    // Owner, 8 Dec "option a": Education, Logistics, Construction & Skilled Trades, Hospitality, Retail, Other.
    for (const v of ["education", "logistics", "construction-trades", "hospitality", "retail", "other"]) {
      const expr = jobFunctionOrExpression(v)!;
      expect(expr, v).toContain("category.in.(");
      expect(expr, v).not.toContain(`category.eq.${v}`);
      // flag OFF: the legacy branch has an explicit case (applyCategoryFallback) or an exact equality.
      const fallback = categoryFallbackOrClause(v, true);
      if (v === "other") expect(fallback).toBeNull();
      else expect(fallback, v).toContain(`category.eq.${v}`);
    }
  });

  it("route: flag OFF keeps the old branches, flag ON goes through the helper", () => {
    // Asserted on the clause the route SENDS, not on the text of its source: the ladder refactor renamed two locals
    // and a grep for the old text called that a regression (owner, 13 Dec). See
    // src/app/api/jobs/search/__tests__/jobFunctionGate.route.test.ts for the behavioural half.
    expect(jobFunctionFilterEnabled("true")).toBe(true);
    expect(jobFunctionFilterEnabled(undefined)).toBe(false);
    expect(jobFunctionFilterEnabled("false")).toBe(false);
    // The two branches the flag chooses between produce different clauses for the same slug, which is what the
    // route-level test above observes end to end.
    expect(jobFunctionOrExpression("cyber-security")).toContain("title.imatch.(security|cyber)");
  });
});

describe("experience bands", () => {
  it("parses only known tokens", () => expect(parseYearsBands("1-3, 5-8,bogus,8+,1-3")).toEqual(["1-3", "5-8", "8+"]));
  it("builds the overlap clauses inside the states-years guard", () => {
    // 24 Dec 2026: a band now requires the row to STATE years. The overlap clauses are unchanged, but they sit inside
    // one `and(...)` with the states-years guard, because a job that states no years has not been shown to ask for
    // anything - which is what the client already does (`leanList.ts`, statedYearsRange).
    expect(yearsBandsOrExpression(["1-3", "8+"])).toBe(
      // 25 Dec 2026: the same shape, over the pair that carries data (experience_years_min / experience_years_max).
      // The old pair is NULL on every active row, so a clause built on it admitted the whole corpus.
      "and(or(experience_years_min.not.is.null,experience_years_max.not.is.null),or(and(or(experience_years_min.is.null,experience_years_min.lte.3),or(experience_years_max.is.null,experience_years_max.gte.1)),and(or(experience_years_max.is.null,experience_years_max.gte.8))))"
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
