/**
 * A markdown resume is accepted by the upload (the accept list names .md) and the parser read its syntax as content:
 * the name came out `# Priya Sharma` and the headline `## Summary`, so the resume row was titled
 * `# # Priya Sharma - Resume` and the account name in the app shell read `# Priya Sharma` (live walk, 23 Dec 2026).
 *
 * The fix is in the parser, not in the accept list: the structure is stripped before any field is read, so the same
 * document as markdown and as plain text produces the same profile. These cells hold both halves: markdown parses to
 * clean fields, and the markdown of a plain-text resume parses to the SAME fields.
 */
import { describe, expect, it } from "vitest";
import { parseResumeText } from "@/lib/resume/parser";
import { parseResumeProfileRules } from "@/lib/onboarding/resumeProfile";

// The six-line markdown resume the walk used: a name heading, a Summary heading with a body line, an Experience
// heading with one role, and a skills line with emphasis markers.
const MARKDOWN_RESUME = [
  "# Priya Sharma",
  "## Summary",
  "Product manager with 6 years in B2B SaaS.",
  "## Experience",
  "Senior Product Manager at Acme Corp (2020 - 2024)",
  "- **Roadmapping**, **Analytics**",
].join("\n");

// The same document as plain text: no markers, nothing else changed.
const PLAIN_RESUME = [
  "Priya Sharma",
  "Summary",
  "Product manager with 6 years in B2B SaaS.",
  "Experience",
  "Senior Product Manager at Acme Corp (2020 - 2024)",
  "Roadmapping, Analytics",
].join("\n");

const nameOf = (text: string) => parseResumeText(text).profile?.name ?? "";

describe("a markdown resume is read as a resume, not as syntax", () => {
  it("takes the name without the heading marker", () => {
    expect(nameOf(MARKDOWN_RESUME)).toBe("Priya Sharma");
  });

  it("does not take a heading as the headline or the title", () => {
    const profile = parseResumeText(MARKDOWN_RESUME).profile as any;
    expect(profile.name).toBe("Priya Sharma");
    // The old parse answered "## Summary" here, which the review screen showed as Target Headline.
    expect(profile.headline ?? "").not.toContain("#");
    expect(profile.headline ?? "").not.toContain("**");
    // Nothing that reaches the screen carries a marker.
    const serialized = JSON.stringify(profile);
    expect(serialized).not.toContain("#");
    expect(serialized).not.toContain("**");
  });

  it("parses the markdown to the same profile the plain text gives", () => {
    const md = parseResumeText(MARKDOWN_RESUME).profile as any;
    const txt = parseResumeText(PLAIN_RESUME).profile as any;
    expect(md.name).toBe(txt.name);
    expect(md.headline ?? "").toBe(txt.headline ?? "");
    expect((md.experience || []).map((e: any) => e.role)).toEqual((txt.experience || []).map((e: any) => e.role));
  });

  it("keeps the ranking profile's name and titles clean too", () => {
    const rules = parseResumeProfileRules(MARKDOWN_RESUME, new Date("2026-12-23T00:00:00Z"));
    const serialized = JSON.stringify(rules);
    expect(serialized).not.toContain("#");
    expect(serialized).not.toContain("**");
  });

  it("finds a section heading written as a markdown heading", () => {
    // The ranking profile reads the raw lines for its sections. A heading written "## Skills" is a heading to the
    // reader and to GitHub; without stripping it is an unrecognised line, so the skills under it were never read.
    const md = ["Priya Sharma", "Product Manager", "## Skills", "Roadmapping, Analytics, SQL"].join("\n");
    const rules = parseResumeProfileRules(md, new Date("2026-12-23T00:00:00Z"));
    expect(rules.skills.map((s) => s.toLowerCase())).toContain("roadmapping");
  });

  it("leaves a markdown file with no headings alone", () => {
    const noHeadings = "Priya Sharma\nProduct manager\nAcme Corp 2020 - 2024";
    expect(nameOf(noHeadings)).toBe("Priya Sharma");
    const md = parseResumeText(noHeadings).profile as any;
    expect(md.name).toBe("Priya Sharma");
    expect(md.headline ?? "").not.toContain("#");
  });
});
