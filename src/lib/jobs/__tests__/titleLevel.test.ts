import { describe, expect, it } from "vitest";
import { inferJobLevel } from "../jobLevel";
import { seniorityExperience } from "../seniorityExperience";

const stored = (title: string) => seniorityExperience({ title }).level.value;

describe("title level: whole words, with exceptions", () => {
  // [title, stored level, card label]
  it.each([
    // Whole words that are not a level.
    ["Staff Nurse", null, "Mid-Senior"],
    ["Staff Nurse - ICU", null, "Mid-Senior"],
    ["Staff Registered Nurse", null, "Mid-Senior"],
    ["Staff RN", null, "Mid-Senior"],
    ["Staff Accountant", null, "Mid-Senior"],
    ["Staff Physical Therapist", null, "Mid-Senior"],
    ["Lead Generation Specialist", null, "Mid-Senior"],
    ["Data Entry Clerk", null, "Mid-Senior"],
    ["Senior Living Caregiver", null, "Mid-Senior"],
    // Parts of longer words.
    ["Misleading Claims Analyst", null, "Mid-Senior"],
    ["Staffing Coordinator", null, "Mid-Senior"],
    ["Leadership Development Coach", null, "Mid-Senior"],
    ["Internal Auditor", null, "Mid-Senior"],
    ["International Sales Manager", null, "Mid-Senior"],
    // Abbreviations without a dot.
    ["Sr Software Engineer", "senior", "Senior"],
    ["Jr Developer", "entry", "Entry"],
    // An exception only cancels its own word.
    ["Senior Staff Nurse", "senior", "Senior"],
    ["Lead Staff Nurse", "lead", "Staff"],
    ["Senior Lead Generation Manager", "senior", "Senior"],
    // Real levels stay as they were.
    ["Staff Software Engineer", "lead", "Staff"],
    ["Software Engineer, Staff", "lead", "Staff"],
    ["Senior Staff Engineer", "lead", "Staff"],
    ["Principal Architect", "lead", "Staff"],
    ["Tech Lead, Payments", "lead", "Staff"],
    ["Team Leader", "lead", "Staff"],
    ["Sr. QA Engineer", "senior", "Senior"],
    ["Senior Associate", "senior", "Senior"],
    ["Entry-Level Analyst", "entry", "Entry"],
    ["Sales Associate", "entry", "Entry"],
    ["Associate Director", "director", "Director"],
    ["Chief of Staff", "director", "Director"],
    ["Software Engineer", null, "Mid-Senior"],
  ])("%s", (title, level, label) => {
    expect(stored(title)).toBe(level);
    expect(inferJobLevel(title)).toBe(label);
  });

  it("an intern title is labelled Intern, and the stored level still needs the internship job type", () => {
    expect(inferJobLevel("Software Engineering Intern")).toBe("Intern");
    expect(stored("Software Engineering Intern")).toBeNull();
    expect(seniorityExperience({ title: "Engineer", job_type: "internship" }).level.value).toBe("intern");
  });
});
