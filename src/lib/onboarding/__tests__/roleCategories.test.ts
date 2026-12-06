import { describe, expect, it } from "vitest";
import { categoryForCustomRole, deriveCategoriesFromRoles } from "../roleCategories";

describe("custom role categories (whole words, no engineering default)", () => {
  it("Paid Ads Manager is marketing, not ai", () => {
    expect(deriveCategoriesFromRoles(["Paid Ads Manager"])).toEqual(["marketing"]);
  });
  it("Growth / Performance Marketer is marketing", () => {
    expect(deriveCategoriesFromRoles(["Growth Marketer", "Performance Marketer"])).toEqual(["marketing"]);
  });
  it("Retail Associate gets no category", () => {
    expect(deriveCategoriesFromRoles(["Retail Associate"])).toEqual([]);
    expect(categoryForCustomRole("Retail Associate")).toBeNull();
  });
  it("Email Marketing Manager is marketing, not ai", () => {
    expect(deriveCategoriesFromRoles(["Email Marketing Manager"])).toEqual(["marketing"]);
  });
  it("matches ai, hr and ui only as whole words", () => {
    expect(categoryForCustomRole("AI Researcher")).toBe("ai");
    expect(categoryForCustomRole("HR Business Partner")).toBe("hr");
    expect(categoryForCustomRole("UI Designer")).toBe("design");
    expect(categoryForCustomRole("Chair Maker")).toBeNull();
    expect(categoryForCustomRole("Fluid Dynamics Lead")).toBeNull();
    expect(categoryForCustomRole("Shrimp Farmer")).toBeNull();
  });
  it("explicit engineering words still map to engineering", () => {
    expect(deriveCategoriesFromRoles(["Backend Developer"])).toEqual(["engineering"]);
  });
  it("explicit engineering and design words win over marketing words", () => {
    expect(categoryForCustomRole("Performance Test Engineer")).toBe("engineering");
    expect(categoryForCustomRole("Content Designer")).toBe("design");
    expect(categoryForCustomRole("Growth Marketer")).toBe("marketing");
    expect(categoryForCustomRole("Paid Ads Manager")).toBe("marketing");
  });
  it("de-duplicates and keeps first-seen order", () => {
    expect(deriveCategoriesFromRoles(["SEO Specialist", "Paid Ads Manager", "Retail Associate"])).toEqual(["marketing"]);
  });
});
