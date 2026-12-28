import { describe, expect, it } from "vitest";
import { seniorityExperience } from "@/lib/jobs/seniorityExperience";

/**
 * A posting that states its years without the word "experience" still states them.
 *
 * The guard that keeps an employer's age out of the reader's requirement used to require the word "experience" in the
 * sentence, so the two sentences below - the shape most postings use for a requirement list - read as no requirement at
 * all. The phrase's own grammar now decides: a gerund, a preposition and a noun, a requirement word, or a labelled
 * field states years; anything else does not.
 */
const stated = [
  ["5+ years designing and deploying automated industrial equipment", 5],
  ["4+ years in CRM / lifecycle / retention marketing in product companies", 4],
  ["8+ years of quota-carrying B2B sales, with a record of hitting your number", 8],
  ["0–1 years as a software engineer (strong candidates have shipped something)", 0],
  ["Exp : 5+ Years", 5],
] as const;

describe("years stated without the word experience", () => {
  it.each(stated)("%s", (description, expected) => {
    expect(seniorityExperience({ title: "Engineer", description }).years.min).toBe(expected);
  });
});

/**
 * The must-stay-null list, verbatim. Each is a sentence a reader would be misled by: an age threshold, a legal or
 * eligibility condition, an employer's own age, a benefit that accrues with tenure, an industry statement, an award, or
 * the company's expertise. If a future change makes any of these state years, that change is wrong.
 */
const mustStayNull = [
  "You must be at least 18 years of age at the start of the internship.",
  "Are you at least 18 years old?",
  "18+ years old with a high school diploma or GED.",
  "Must be 21 years or older to serve alcohol.",
  "With 20+ years in business and 42 schools across 11 states, we offer stability.",
  "Operating for over 20 years, we specialize in workflow processes.",
  "We have 15 years of experience building teams.",
  "For 30 years, the Life Sciences industry has relied on a consultant-led model.",
  "Health Insurance: Available to eligible full-time employees after 1 year.",
  "Vesting after 3 years of service.",
  "You must be legally authorized to work in the US for 3 years.",
  "A clean driving record for the past 5 years is required.",
  "Our company was founded 24 years ago.",
  "15+ years as a Great Place to Work in Ireland & the UK.",
  "With over 25+ years of expertise, Lepton delivers geospatial products.",
] as const;

describe("years that are not a requirement stay unstated", () => {
  it.each(mustStayNull)("%s", (description) => {
    expect(seniorityExperience({ title: "Engineer", description }).years.min).toBeNull();
  });
});
