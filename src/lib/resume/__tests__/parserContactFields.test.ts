import { describe, expect, it } from "vitest";
import { parseResumeText } from "@/lib/resume/parser";

// Owner, 15 Dec, from a one-page PDF walked live: the review screen came back with an empty phone although the
// document had one, and with the section heading "Summary" sitting in the Target Headline field. Both reproduce on
// the parser's own text path, so they are parser defects rather than anything in the review screen.
const RESUME = `Priya Raman
Bengaluru, India | priya.raman@example.com | +91 98765 43210

Summary
Frontend engineer with 6 years building React and TypeScript products.

Experience
Senior Frontend Engineer - Nimbus Labs (Mar 2021 - Present)
- Rebuilt the reporting UI in React and TypeScript.
Frontend Engineer - Kestrel Systems (Jul 2018 - Feb 2021)
- Built a GraphQL gateway in Node.js used by four teams.

Skills
React, TypeScript, JavaScript, GraphQL, Node.js, Playwright

Education
B.E. Computer Science, 2018`;

const profileOf = (text: string) => {
  const out: any = parseResumeText(text);
  return out.profile ?? out;
};

describe("contact fields a document actually contains", () => {
  it("reads a phone written in the 5-5 grouping used outside the US", () => {
    expect(profileOf(RESUME).phone).toBe("+91 98765 43210");
  });

  it("still reads a US-shaped number", () => {
    expect(profileOf("Alex Morgan\nalex@example.com | (555) 234-5678\n").phone).toBe("(555) 234-5678");
  });

  it("does not invent a phone from dates or from a number in the body", () => {
    const noPhone = profileOf(`Alex Morgan
alex@example.com

Experience
Engineer - Acme (2018 - 2021)
- Shipped 1200000 requests a day.`);
    expect(noPhone.phone).toBe("");
  });

  it("never writes a placeholder into a field: an unknown institution stays empty and flagged", () => {
    // Live on 15 Dec the review screen showed "University / College" in the institution field for a document whose
    // education line named a degree but no college. That string was written by the parser as data.
    const p = profileOf(RESUME);
    const edu = (p.education || [])[0] || {};
    expect(String(edu.institution || "")).not.toBe("University / College");
    expect(edu.institution || "").toBe("");
    expect(edu.needsReview).toBe(true);
  });

  it("never puts a section heading in the headline", () => {
    const p = profileOf(RESUME);
    expect(p.headline.toLowerCase()).not.toBe("summary");
    expect(p.headline.toLowerCase()).not.toMatch(/^(summary|experience|education|skills|profile|about)$/);
  });
});
