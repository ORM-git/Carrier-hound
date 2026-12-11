import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeCategoryValue, JOB_FUNCTION_VALUE_LABELS } from "@/lib/jobs/jobFunctions";
import { jobFunctionOrExpression } from "@/lib/jobs/jobFunctionFilter";

// A category can reach /api/jobs/search as its display label instead of its value (old link, bookmark, preset saved
// before a rename). The route only resolves values, and JOB_FUNCTION_FILTER_V2 turns an unknown token into
// category.eq.engineering-and-software plus a whole-word title match, which matches nothing: measured live,
// ?category=Engineering%20%26%20Software answered 200 with 0 jobs while ?category=engineering answered 25.

describe("category label -> value", () => {
  it("resolves every canonical label back to its value", () => {
    for (const [value, label] of Object.entries(JOB_FUNCTION_VALUE_LABELS)) {
      expect(normalizeCategoryValue(label)).toBe(value);
    }
  });

  it("resolves the chip label that was answering zero rows", () => {
    expect(normalizeCategoryValue("Engineering & Software")).toBe("engineering");
    expect(normalizeCategoryValue("AI & Machine Learning")).toBe("ai");
    expect(normalizeCategoryValue("Sales & Business Development")).toBe("sales");
    expect(normalizeCategoryValue("Operations & Logistics")).toBe("operations");
  });

  it("is case and whitespace tolerant", () => {
    expect(normalizeCategoryValue("  engineering & software  ")).toBe("engineering");
    expect(normalizeCategoryValue("HEALTHCARE")).toBe("healthcare");
  });

  it("leaves a value, an unknown token and an empty param untouched", () => {
    expect(normalizeCategoryValue("engineering")).toBe("engineering");
    expect(normalizeCategoryValue("devops")).toBe("devops");
    expect(normalizeCategoryValue("not-a-category")).toBe("not-a-category");
    expect(normalizeCategoryValue("")).toBe("");
    expect(normalizeCategoryValue(null)).toBe("");
  });

  it("makes the V2 expression for the label identical to the one for its value", () => {
    const viaLabel = jobFunctionOrExpression(normalizeCategoryValue("Engineering & Software"));
    const viaValue = jobFunctionOrExpression("engineering");
    expect(viaLabel).toBe(viaValue);
    expect(viaLabel).toContain("category.in.(");
    // the unresolved label produces an exact category that cannot exist, plus a whole-word title match
    expect(jobFunctionOrExpression("Engineering & Software")).toContain("category.eq.engineering-and-software");
  });

  it("the search route resolves the category param before either path reads it", () => {
    const src = readFileSync(join(process.cwd(), "src/app/api/jobs/search/route.ts"), "utf8");
    expect(src).toContain('const category = normalizeCategoryValue(searchParams.get("category"));');
    expect(src).not.toContain('const category = searchParams.get("category") || "";');
  });
});
