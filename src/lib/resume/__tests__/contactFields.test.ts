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

  // QA2 (9 Dec) on the first version of the rule: a 5+5 shape with no boundary matches inside an order
  // number. These four must yield nothing, and the first is a pure regression against main.
  it.each([
    ["Order No 12345 67890", "an order number"],
    ["Ref 560001 12345", "a reference that is six digits plus five"],
    ["123456789012", "a twelve-digit run"],
    ["Invoice 2025123456789", "a thirteen-digit run"],
  ])("does not read %s as a phone (%s)", (text) => {
    expect(extractPhone(text)).toBe("");
  });

  // ...and the tightening must not eat the numbers that are real.
  it.each([
    ["+91 98765 43210", "+91 98765 43210"],
    ["+91-98765-43210", "+91-98765-43210"],
    ["98765 43210", "98765 43210"],
    ["Call me on 9876543210 today", "9876543210"],
    ["(555) 123-4567", "(555) 123-4567"],
    ["+1 555 123 4567", "+1 555 123 4567"],
    ["+91 80 2345 6789", "+91 80 2345 6789"],
    // QA2 (9 Dec) on round two: an optional trailing group swallowed the next field.
    ["+91 98765 43210 2020", "+91 98765 43210"],
    ["+91 98765 43210, 2019-2021", "+91 98765 43210"],
  ])("still reads %s", (text, expected) => {
    expect(extractPhone(text)).toBe(expected);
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
  it("is not taken from the Summary heading, and not from the summary sentence under it", () => {
    // This cell used to assert the opposite - that the headline WAS "Analyst with five years of experience." - which
    // is the duplication row 184 records: the same sentence in Target Headline and in Professional Summary. A section
    // heading now ends the header block, so the headline is the role the resume states.
    const parsed = parseResumeText([
      "Ravi Kumar",
      "ravi.kumar@example.com",
      "Summary",
      "Analyst with five years of experience.",
      "Experience",
      "Data Analyst, Acme Corp  Jan 2020 - Present",
    ].join("\n"));
    expect(parsed.profile.headline).not.toBe("Analyst with five years of experience.");
    expect(parsed.profile.headline).not.toBe("Summary");
    expect(parsed.profile.headline).toContain("Data Analyst");
    expect(parsed.profile.summary).toBe("Analyst with five years of experience.");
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

  it("leaves the company flagged rather than filling it with a sentence", () => {
    // Owner, 13 Dec: an empty company that the review screen flags is honest; a sentence in the company
    // field looks like data and is not. The only neighbour of the dates here is a bullet, with no marker.
    const parsed = parseResumeText([
      "Ravi Kumar",
      "ravi.kumar@example.com",
      "Experience",
      "Mar 2021 - Present",
      "Built reporting pipelines in SQL and maintained the nightly ETL.",
    ].join("\n"));
    const row = parsed.profile.experience[0];
    expect(row?.company).toBe("Company Name (Needs Confirmation)");
    expect(row?.needsReview).toBe(true);
  });
});
