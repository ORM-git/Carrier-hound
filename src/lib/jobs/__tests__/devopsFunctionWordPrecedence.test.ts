// 25 Dec 2026: the function word wins over the infrastructure or security word in the devops branch of detectCategory.
// The six titles are the shapes of the live sample of wrong devops rows (22,637 active rows stored devops); each one
// put a business function beside a Cloud, Infrastructure, Cyber Security or Site Reliability word.
import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

describe("a business title that names an infrastructure or security word is that business role", () => {
  it.each([
    ["Senior Finance Manager, Cloud Infrastructure Operations", "finance"], // loose path; finance was not in its guard
    ["Senior Analyst, Infrastructure Finance", "finance"], // loose path; 'analyst' counted as IT context
    ["General Counsel, Cyber Security", "legal"], // security path, which had no guard
    ["Technical Recruiter, Security", "hr"], // security path
    ["Marketing Manager, Cybersecurity (Content Focus)", "marketing"], // security path
  ])("%s -> %s", (title, category) => {
    expect(detectCategory(title, [])).toBe(category);
  });

  it("Site Reliability Operations Analyst - Legal leaves devops (strong path no longer claims it)", () => {
    expect(detectCategory("Site Reliability Operations Analyst - Legal", [])).not.toBe("devops");
  });
});

describe("a technical role noun keeps the row in devops, whatever the business word", () => {
  it.each([
    "Security Engineer, Legal Tech",
    "DevOps Engineer - Finance Systems",
    "Site Reliability Engineer, Payments",
    "Cloud Infrastructure Engineer",
    "Security Compliance Analyst", // GRC is the security discipline; compliance is not a function word here
    "SOC Analyst",
  ])("%s -> devops", (title) => {
    expect(detectCategory(title, [])).toBe("devops");
  });
});
