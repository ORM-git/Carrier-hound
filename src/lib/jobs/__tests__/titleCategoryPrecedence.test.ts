// Owner report, 12 Dec: the devops chip returned "Enterprise Security Sales Specialist" and "Platform Partnerships
// Manager". The rows really carried category='devops': detectCategory matched a bare 'platform' or 'security'
// anywhere in the title. A title that names a sales, partnerships or channel role is that role, so the override now
// decides before any domain keyword.
import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

describe("a sales title wins over a domain word in the same title", () => {
  const salesTitles = [
    "Enterprise Security Sales Specialist",
    "Platform Partnerships Manager",
    "Large User Sales Managers, Platform Partnerships",
    "Manager, Demand Platform Partnerships",
    "Partner Manager, Platform Partnerships",
    "Senior Manager, Channel & AdTech Platform Partnerships",
    "Business Development Manager - Cybersecurity",
    "Account Executive, NeoCloud",
    "Account Manager Platform Partnerships (m/f/d)",
    "Senior Pre-Sales Consultant - CyberSecurity",
    "District Sales Manager-Commercial Integrated Security System",
    "Sales Manager - GPU Compute & AI Model APIs",
  ];
  it.each(salesTitles)("%s is sales", (title) => {
    expect(detectCategory(title)).toBe("sales");
  });

  it("a domain title with no sales word is unchanged", () => {
    expect(detectCategory("Platform Engineer, Cloud Infrastructure")).toBe("devops");
    expect(detectCategory("Security Engineer")).toBe("devops");
    expect(detectCategory("Senior Manager, Product Design")).toBe("design");
    expect(detectCategory("Machine Learning Engineer")).toBe("ai");
  });

  it("whole words only: a brand that starts with 'sales' is not a sales role", () => {
    expect(detectCategory("Salesforce Developer")).toBe("engineering");
    expect(detectCategory("Salesforce Administrator")).not.toBe("sales");
  });

  it("the override itself reads the title only", () => {
    // 'partnerships' reaches no other branch, so a tag alone cannot move a role: the title has to say it.
    expect(detectCategory("Backend Engineer", ["partnerships"])).toBe("engineering");
    expect(detectCategory("Partnerships Manager")).toBe("sales");
  });
});
