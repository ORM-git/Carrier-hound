import { describe, it, expect } from "vitest";
import { planCompanyClassification, companyNeedsClassification } from "../companyClassificationRepair";

/**
 * Row 44. The repair fills an empty category/industry on a company the ingest already has; it never overwrites an
 * answer, never invents one, and skips the industry half on a database without those columns.
 *
 * The guard cells below are written to red when the thing they guard is removed:
 *  - "never overwrites" reds if the `!row.industry` / `!row.category` checks go,
 *  - "no evidence" reds if detectCompanyCategory's OTHER_STARTUPS fallback comes back,
 *  - "skips without the columns" reds if the probe is ignored.
 */
describe("company classification repair (row 44)", () => {
  it("fills an empty industry from a confident classifier answer", () => {
    const patch = planCompanyClassification(
      { id: "c1", name: "Tata Consultancy Services", slug: "tcs", domain: "tcs.com", category: null, industry: null },
      { industryColumns: true }
    );
    expect(patch).not.toBeNull();
    expect(patch!.industry).toBe("it-services");
    expect(patch!.industry_source).toBe("rules");
    expect(patch!.industry_confidence).toBeTruthy();
    // A company the lists name also gets its category filled in the same write.
    expect(patch!.category).toBe("INDIAN_IT_AND_OTHER");
  });

  it("never overwrites a stored industry or a stored category", () => {
    const patch = planCompanyClassification(
      { id: "c2", name: "Tata Consultancy Services", slug: "tcs", domain: "tcs.com", category: "MNC_BIGTECH", industry: "healthcare" },
      { industryColumns: true }
    );
    expect(patch).toBeNull();
  });

  it("does not invent a category for a company nobody classified (row 43)", () => {
    const patch = planCompanyClassification(
      { id: "c3", name: "Acme Robotics Lab", slug: "acme-robotics", domain: "acmerobotics.io", category: null, industry: null },
      { industryColumns: true }
    );
    // No evidence: no category. No industry term matched either, so there is nothing to write at all.
    expect(patch?.category).toBeUndefined();
    expect(patch).toBeNull();
  });

  it("skips the industry half on a database without the industry columns, and still fills the category", () => {
    const patch = planCompanyClassification(
      { id: "c4", name: "Google", slug: "google", domain: "google.com", category: null, industry: null },
      { industryColumns: false }
    );
    expect(patch).toEqual({ id: "c4", category: "MNC_BIGTECH" });
  });

  it("counts a row as needing repair when either field is empty", () => {
    expect(companyNeedsClassification({ id: "x", name: "A", category: "MNC_BIGTECH", industry: "telecom" })).toBe(false);
    expect(companyNeedsClassification({ id: "x", name: "A", category: "MNC_BIGTECH", industry: null })).toBe(true);
    expect(companyNeedsClassification({ id: "x", name: "A", category: null, industry: "telecom" })).toBe(true);
    expect(companyNeedsClassification({ id: "", name: "A", category: null, industry: null })).toBe(false);
  });
});
