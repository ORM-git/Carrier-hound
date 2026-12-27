import { describe, expect, it } from "vitest";
import { categoryForCustomRole, deriveCategoriesFromRoles } from "../roleCategories";

describe("custom role categories (whole words, no engineering default)", () => {
  it("Paid Ads Manager is marketing, not ai", () => {
    expect(deriveCategoriesFromRoles(["Paid Ads Manager"])).toEqual(["marketing"]);
  });
  it("Growth / Performance Marketer is marketing", () => {
    expect(deriveCategoriesFromRoles(["Growth Marketer", "Performance Marketer"])).toEqual(["marketing"]);
  });
  // 13 Dec: this used Retail Associate as its example of a custom role that maps to nothing. Retail gained role
  // titles that day, so Retail Associate is taxonomy now and maps to retail - the assertion is rewritten rather than
  // deleted, and a role that really is custom keeps proving the original point.
  it("a custom role still gets no category, and a role that joined the taxonomy maps to its own", () => {
    expect(deriveCategoriesFromRoles(["Chief Vibes Officer"])).toEqual([]);
    expect(categoryForCustomRole("Chief Vibes Officer")).toBeNull();
    expect(deriveCategoriesFromRoles(["Retail Associate"])).toEqual(["retail"]);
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
    expect(deriveCategoriesFromRoles(["SEO Specialist", "Paid Ads Manager", "Chief Vibes Officer"])).toEqual(["marketing"]);
  });
});
