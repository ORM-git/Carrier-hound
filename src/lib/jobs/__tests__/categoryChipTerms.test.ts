// Four chips where a bare sector word was standing in for an occupation. Each case is a title a reader saw on the
// wrong chip's page, and each "still matches" case is the real occupation the bare word was there for - because a
// term edit that only removes is not a fix, it is a smaller chip.
import { describe, expect, it } from "vitest";

import { categoryFilterSpec, matchesCategorySpec } from "@/lib/jobs/categoryTitleFallback";

const inChip = (slug: string, title: string) =>
  matchesCategorySpec({ category: "other", title }, categoryFilterSpec(slug, true)!);

describe("product does not reach design or marketing", () => {
  it("a product designer and a product marketing manager are not product roles", () => {
    expect(inChip("product", "Senior Product Designer")).toBe(false);
    expect(inChip("product", "Product Marketing Manager")).toBe(false);
  });

  it("but a product manager, owner and analyst still are", () => {
    expect(inChip("product", "Product Manager")).toBe(true);
    expect(inChip("product", "Product Owner")).toBe(true);
    expect(inChip("product", "Product Analyst")).toBe(true);
  });
});

describe("marketing does not reach sales, recruiting or design through GTM", () => {
  it("GTM in a sales, recruiting or engineering title is not marketing", () => {
    expect(inChip("marketing", "Technical Product Manager, GTM")).toBe(false);
    expect(inChip("marketing", "Lead Recruiter (GTM)")).toBe(false);
    expect(inChip("marketing", "Senior AI Enablement Engineer, GTM")).toBe(false);
    expect(inChip("marketing", "Visual Designer / Social Media Designer")).toBe(false);
  });

  it("but the marketing occupations still are", () => {
    expect(inChip("marketing", "Social Media Manager")).toBe(true);
    expect(inChip("marketing", "Growth Marketer")).toBe(true);
    expect(inChip("marketing", "Product Marketing Manager")).toBe(true);
    expect(inChip("marketing", "Copywriter")).toBe(true);
  });
});

describe("education is the occupations, not the word", () => {
  it("a sales or design title that says education is not an education job", () => {
    expect(inChip("education", "Strategic Account Executive (Higher Education)")).toBe(false);
    expect(inChip("education", "Designer II/III - Education")).toBe(false);
    expect(inChip("education", "Patient Education Consultant")).toBe(false);
  });

  it("and the teaching occupations are", () => {
    expect(inChip("education", "Special Education Paraprofessional")).toBe(true);
    expect(inChip("education", "High School Social Studies Teacher")).toBe(true);
    expect(inChip("education", "Lecturer in Economics")).toBe(true);
  });

  // The bare word was standing in for two occupations. Only teaching was asserted first, and the advising half went
  // missing on the live chip - so there is a must-stay case for each occupation the word was covering, not one for
  // the word.
  it("and the advising and administration occupations are, not just the teaching ones", () => {
    expect(inChip("education", "Education Counsellor")).toBe(true);
    expect(inChip("education", "Admissions Counselor")).toBe(true);
    expect(inChip("education", "Academic Advisor")).toBe(true);
    expect(inChip("education", "School Administrator")).toBe(true);
  });
});

describe("hospitality is the lodging and food-service occupations", () => {
  it("a product or sales title that says hotel is not a hospitality job", () => {
    expect(inChip("hospitality", "Staff Product Manager, Hotel")).toBe(false);
    expect(inChip("hospitality", "Sales Manager, Hospitality Tech")).toBe(false);
  });

  it("and the occupations are, including the supervisor roles a shorter list lost", () => {
    expect(inChip("hospitality", "Restaurant Shift Supervisor")).toBe(true);
    expect(inChip("hospitality", "Restaurant Assistant Manager")).toBe(true);
    expect(inChip("hospitality", "Hotel Manager")).toBe(true);
    expect(inChip("hospitality", "Barista")).toBe(true);
    expect(inChip("hospitality", "Guest Services Agent")).toBe(true);
  });
});
