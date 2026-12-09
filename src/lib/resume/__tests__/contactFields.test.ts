import { describe, expect, it } from "vitest";
import { extractPhone, parseResumeText } from "../parser";

/**
 * Owner report 9 Dec: the contact block came back empty on an Indian resume. The old phone pattern only
 * knew the North-American 3-3-4 grouping, the location scan skipped any line that also carried the email,
 * and the headline was taken from the "Summary" heading. Each is a visible wrong value on a real resume.
 */
describe("phone extraction", () => {
  it("reads an Indian number", () => {
    expect(extractPhone("Ravi Kumar | +91 98765 43210 | ravi@example.com")).toBe("+91 98765 43210");
  });

  it("reads an Indian number with dashes", () => {
    expect(extractPhone("Contact: +91-98765-43210")).toBe("+91-98765-43210");
  });

  it("still reads the North-American form", () => {
    expect(extractPhone("Jane Doe (555) 123-4567")).toBe("(555) 123-4567");
  });

  it("returns nothing when there is no phone", () => {
    expect(extractPhone("Jane Doe, jane@example.com")).toBe("");
  });
});

describe("location on a contact line that also carries the email", () => {
  it("extracts the city instead of skipping the line", () => {
    const parsed = parseResumeText([
      "Ravi Kumar",
      "ravi.kumar@example.com | +91 98765 43210 | Pune, Maharashtra",
      "Summary",
      "Analyst with five years of experience.",
      "Experience",
      "Data Analyst, Acme Corp  Jan 2020 - Present",
    ].join("\n"));
    const location = parsed.facts.find((f) => f.label === "Location");
    expect(location?.value).toBe("Pune, Maharashtra");
  });
});

describe("headline", () => {
  it("is not taken from the Summary heading", () => {
    const parsed = parseResumeText([
      "Ravi Kumar",
      "ravi.kumar@example.com",
      "Summary",
      "Analyst with five years of experience.",
      "Experience",
      "Data Analyst, Acme Corp  Jan 2020 - Present",
    ].join("\n"));
    expect(parsed.profile.headline).toBe("Analyst with five years of experience.");
  });
});

describe("company segment", () => {
  it("drops a trailing opening bracket left by the PDF", () => {
    const parsed = parseResumeText([
      "Ravi Kumar",
      "ravi.kumar@example.com",
      "Experience",
      "Data Analyst",
      "Zephyr Analytics (",
      "Mar 2021 - Present",
      "Built reporting pipelines in SQL.",
    ].join("\n"));
    const company = parsed.profile.experience[0]?.company ?? "";
    expect(company).toBe("Zephyr Analytics");
  });
});
