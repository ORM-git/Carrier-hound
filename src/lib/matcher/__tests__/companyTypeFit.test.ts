import { describe, it, expect } from "vitest";
import { companyTypeFit } from "@/lib/matcher/companyTypeFit";

describe("companyTypeFit", () => {
  it("is a match when the employer's type is one the reader targets", () => {
    const fit = companyTypeFit("MNC_BIGTECH", ["MNC_BIGTECH", "OTHER_STARTUPS"]);
    expect(fit.verdict).toBe("match");
    expect(fit.score).toBe(100);
    expect(fit.label).toBe("MNC / Big Tech");
  });

  it("is a different type, scored 0, when the employer is not one the reader targets", () => {
    const fit = companyTypeFit("INDIAN_IT_AND_OTHER", ["MNC_BIGTECH"]);
    expect(fit.verdict).toBe("different");
    expect(fit.score).toBe(0);
  });

  it("is unknown, not zero, when the row carries no company category", () => {
    // 4.8% of active rows: the part says unknown rather than claiming the employer's type is wrong.
    const fit = companyTypeFit(null, ["MNC_BIGTECH"]);
    expect(fit.verdict).toBe("unknown");
    expect(fit.score).toBeNull();
    expect(fit.category).toBeNull();
  });

  it("is unknown when the reader has chosen no company types", () => {
    const fit = companyTypeFit("MNC_BIGTECH", []);
    expect(fit.verdict).toBe("unknown");
    expect(fit.score).toBeNull();
  });

  it("is unknown for a category id that is not in the taxonomy", () => {
    const fit = companyTypeFit("SOME_FUTURE_ID", ["MNC_BIGTECH"]);
    expect(fit.verdict).toBe("unknown");
    expect(fit.score).toBeNull();
    expect(fit.label).toBeNull();
  });

  it("ignores preference values that are not taxonomy ids", () => {
    const fit = companyTypeFit("HIGH_PRODUCT_YC", ["not-a-type", "HIGH_PRODUCT_YC"]);
    expect(fit.verdict).toBe("match");
  });
});
