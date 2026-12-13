// The classifier that decides every job row's category lives in scripts/utils/sanitizer.ts, which vitest's include
// (src/** and workers/**) never reached: in normal CI it ran untested, and the only suites that touched it were tsx
// scripts that skip without Supabase credentials. That is how a category column can be 38.9% wrong in devops and
// 64.8% wrong in product while every test is green. This file is the harness that was missing.
//
// Two rules for anything added here, because a classifier suite that is easy to write is usually one that proves
// nothing: the fixtures include rows that come out WRONG today (pinned with it.fails, so fixing one turns its test
// red and the expectation gets promoted), and the order of the rules is asserted, because order is where this file's
// bugs live.
import { describe, expect, it } from "vitest";

import { detectCategory } from "../../../../scripts/utils/sanitizer";

const cat = (title: string, tags: string[] = []) => detectCategory(title, tags);

describe("each family lands in its own category", () => {
  it("product", () => {
    expect(cat("Product Manager")).toBe("product");
    expect(cat("Principal Product Manager")).toBe("product");
    expect(cat("Head of Product")).toBe("product");
  });

  it("program-management", () => {
    expect(cat("Technical Program Manager, Infrastructure")).toBe("program-management");
    expect(cat("Scrum Master")).toBe("program-management");
  });

  it("devops", () => {
    expect(cat("DevOps Engineer")).toBe("devops");
    expect(cat("Principal Platform Engineer")).toBe("devops");
  });

  it("design", () => {
    expect(cat("Product Designer")).toBe("design");
    expect(cat("Graphic Designer")).toBe("design");
  });

  it("construction", () => {
    expect(cat("Construction Project Manager")).toBe("construction-trades");
    expect(cat("Electrician")).toBe("construction-trades");
  });
});

describe("rule order is the classifier's real logic, so it is asserted", () => {
  it("program-management beats devops: a technical program manager is not infrastructure", () => {
    expect(cat("Technical Program Manager, Infrastructure")).toBe("program-management");
    expect(cat("Program Manager, Cloud Platform")).toBe("program-management");
  });

  it("design beats product: a product designer is not a product manager", () => {
    expect(cat("Product Designer")).toBe("design");
    expect(cat("Senior Product Designer")).toBe("design");
  });

  it("ai beats everything below it: an AI product manager is an AI role", () => {
    expect(cat("AI Product Manager")).toBe("ai");
    expect(cat("Machine Learning Engineer")).toBe("ai");
  });

  it("the construction guard keeps its own project managers out of program-management", () => {
    expect(cat("Construction Project Manager")).toBe("construction-trades");
    expect(cat("Site Project Manager - Construction")).toBe("construction-trades");
  });

  it("the guard exclusion keeps guards and officers out of devops", () => {
    expect(cat("Security Guard")).toBe("other");
    expect(cat("Security Officer")).toBe("other");
  });
});

describe("a pay rate is not a function", () => {
  // "hr " matched inside "$24-$27/hr DOE", so every hourly job in the corpus was an HR job. These are the two titles
  // the finding named, asserted here so the guard cannot be loosened back.
  it("an hourly rate in the title is not the HR function", () => {
    expect(cat("Plastic Fabricator | $24-$27/hr DOE | Full Benefits")).not.toBe("hr");
    expect(cat("Caregiver (Flexible Shifts | $12-$15/hr)")).not.toBe("hr");
  });

  it("but the function still is", () => {
    expect(cat("HR Rep")).toBe("hr");
    expect(cat("VP of HR")).toBe("hr");
    expect(cat("HR Junior Specialist")).toBe("hr");
  });
});

describe("rows that come out wrong today, pinned so a fix is visible", () => {
  // it.fails passes only while the assertion FAILS. When one of these starts passing the suite goes red, which is
  // the signal to delete it.fails and keep the assertion. Written this way on purpose: a suite that only asserts
  // today's behaviour would lock the defects in, and one that asserted the fixed behaviour would be red from birth
  // and ignored.

  it("a product manager is not infrastructure just because the team is called platform", () => {
    expect(cat("Product Manager, Platform")).toBe("product");
  });

  it("'platform' in a title does not make a designer infrastructure", () => {
    expect(cat("Senior Product Designer, Platform")).toBe("design");
  });

  it("armed security is a guard, not devops", () => {
    expect(cat("Armed Security Floater")).not.toBe("devops");
  });

  it("front desk security is a guard, not devops", () => {
    expect(cat("Front Desk Security")).not.toBe("devops");
  });

  it("a product manager whose product is security is still a product manager", () => {
    expect(cat("Product Manager, SIEM")).toBe("product");
    expect(cat("Staff Product Manager, Threat Detection")).toBe("product");
  });

  it("SOC as a security operations centre is devops, SOC as System-on-Chip is not", () => {
    expect(cat("SOC Analyst")).toBe("devops");
    expect(cat("SOC Top Level Physical Design Engineer")).not.toBe("devops");
  });

  it("a platform build role is not 'other' just because 'platform' was its only infrastructure word", () => {
    expect(cat("Founding Platform Eng Lead")).not.toBe("other");
    expect(cat("Power Platforms Development Lead")).not.toBe("other");
  });

  it("but cyber security still is infrastructure", () => {
    expect(cat("Security Engineer")).toBe("devops");
    expect(cat("Information Security Analyst")).toBe("devops");
    expect(cat("Cloud Security Architect")).toBe("devops");
    expect(cat("SOC Analyst")).toBe("devops");
  });

  it.fails("a database administrator is a data role, not 'other'", () => {
    expect(cat("Oracle DBA")).toBe("data");
  });

  // Found when this file first ran against main rather than the author's base: the devops rule triggers on devops,
  // sre, infrastructure, cloud, platform and security, but not on "reliability", so an SRE falls through to the
  // engineering rule. "Program Director" matches no program-management term either and lands in other.
  it("a site reliability engineer is devops, not engineering", () => {
    expect(cat("Site Reliability Engineer")).toBe("devops");
  });

  it("a program director is a program role, not 'other'", () => {
    expect(cat("Program Director")).toBe("program-management");
  });
});
