// @vitest-environment jsdom
/**
 * Owner walk, 19 Dec: the Resume page stored five skills from a document whose SKILLS line lists seven. The page
 * parses with parseResumeText, whose skills come from a whole-text vocabulary scan, so anything the vocabulary does
 * not carry is lost - paid social, email and analytics in this document - while the section sits in the text.
 *
 * This drives the real component with the real parser and the walk's real text: the saved profile must carry every
 * skill the document lists.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ extract: vi.fn(), save: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
// The key is a mock, not a constant: the three file cells and the paste cell all run with it nulled, and the Pro cell
// below turns it on to take the branch where the model's answer is merged (28 Dec 2026).
const gq = vi.hoisted(() => ({ key: vi.fn(() => null as string | null), extract: vi.fn() }));
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: gq.key, extractResumeFactsWithGroq: gq.extract }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: h.save,
  getLatestResumeFile: async () => null,
}));
// The real parser runs; only the file read is stubbed, with the text the walk's DOCX produced.
vi.mock("@/lib/resume/parser", async () => ({
  ...(await vi.importActual<any>("@/lib/resume/parser")),
  extractTextFromFile: h.extract,
}));
const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import Upload from "@/components/resume/ResumeUploadAndConfirm";

/** The walk's marketing DOCX, verbatim, as extractTextFromFile returns it. */
const WALK_TEXT = `PRIYA SHARMA
Marketing Manager
Mumbai, India | priya.sharma@example.com
SUMMARY
Brand and growth marketer with 6 years in consumer and B2B marketing.
EXPERIENCE
Marketing Manager, D2C Beauty Brand (2022-2025)
- Owned brand campaigns across Instagram, YouTube and influencer partnerships.
- Ran paid social budgets of USD 250k/year; CAC down 28%.
- Led content strategy, SEO blog programme and email lifecycle marketing.
Marketing Executive, Advertising Agency (2019-2022)
- Planned campaign creative, media buying and client reporting.
- Managed launches for FMCG clients; coordinated PR and events.
SKILLS
Brand strategy, paid social, SEO, content marketing, email, analytics, copywriting
EDUCATION
MBA Marketing, Symbiosis, 2019; BA English, Delhi University, 2017`;

const pick = () => new File(["resume"], "resume.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", lastModified: 1_700_000_000_000 });

beforeEach(() => {
  gq.key.mockReturnValue(null);
  gq.extract.mockReset();
  h.extract.mockReset().mockResolvedValue(WALK_TEXT);
  h.save.mockReset().mockResolvedValue(undefined);
  Object.values(ph).forEach((f) => f.mockReset());
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

/** A resume with no skills anywhere: the amber note has to say so instead of leaving a blank box. */
const NO_SKILLS_TEXT = `ANKIT VERMA
Backend Engineer
Pune, India | ankit.verma@example.com
EXPERIENCE
Senior Backend Engineer, Acme (2021-Present)
- Built the ingestion platform.
EDUCATION
B.Tech Computer Science, COEP, 2014-2018`;

/**
 * A resume whose SKILLS heading survived but whose items did not: two long phrases, so the section reader drops them
 * for length and the loose-line fallback refuses the line (fewer than three items). This is the shape the live walk
 * left behind - a heading on screen, nothing read out of it - and the note has to say that rather than claim there
 * was no skills list.
 */
const UNREAD_SKILLS_TEXT = `ANKIT VERMA
Backend Engineer
Pune, India | ankit.verma@example.com
EXPERIENCE
Senior Backend Engineer, Acme (2021-Present)
- Built the ingestion platform.
SKILLS
Stakeholder management across markets and vendors, budget ownership for campaigns and events
EDUCATION
B.Tech Computer Science, COEP, 2014-2018`;

describe("the Resume page keeps the skills the document lists", () => {
  it("saves every skill from the SKILLS line, not only the ones the vocabulary scan knows", async () => {
    render(<Upload selectedFile={pick()} isPro />);
    // The page never saves without the reader confirming, so the review pane is where the profile is read from.
    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));
    await waitFor(() => expect(h.save).toHaveBeenCalled());
    const saved = h.save.mock.calls.at(-1)![0];
    const skills: string[] = (saved.skills || []).map((s: string) => s.toLowerCase());
    // The document's own list, all seven.
    for (const skill of ["brand strategy", "paid social", "seo", "content marketing", "email", "analytics", "copywriting"]) {
      expect(skills, `"${skill}" is in the document's SKILLS line`).toContain(skill);
    }
  });

  it("applies the same union to pasted text: every skill from its SKILLS line is saved", async () => {
    // Row 536. The paste box is the second door into this screen and it stored parseResumeText's profile as-is, so the
    // walk's own text pasted instead of uploaded lost the same three skills - five stored against seven listed. No cell
    // in this directory drove the paste path at all, which is why it never reddened.
    render(<Upload isPro />);
    fireEvent.click(await screen.findByRole("button", { name: /Paste plain text/i }));
    fireEvent.change(screen.getByPlaceholderText(/Paste your resume contents here/i), { target: { value: WALK_TEXT } });
    fireEvent.click(screen.getByRole("button", { name: /Parse Pasted Text/i }));
    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));
    await waitFor(() => expect(h.save).toHaveBeenCalled());
    const saved = h.save.mock.calls.at(-1)![0];
    const skills: string[] = (saved.skills || []).map((s: string) => s.toLowerCase());
    for (const skill of ["brand strategy", "paid social", "seo", "content marketing", "email", "analytics", "copywriting"]) {
      expect(skills, `"${skill}" is in the pasted text's SKILLS line`).toContain(skill);
    }
  });

  it("keeps the document's skills when the model answers with a shorter list (Pro, pasted text)", async () => {
    // The Pro branch on the paste door (28 Dec 2026). Every cell above runs with `getGroqApiKey` nulled, so the merge at
    // ResumeUploadAndConfirm's paste path - `unionSectionSkills(await extractResumeFactsWithGroq(...), text)` - was
    // code-correct and unpinned. The model here answers with two of the document's seven skills, the shape a real answer
    // takes when it summarises rather than lists.
    gq.key.mockReturnValue("test-key");
    gq.extract.mockImplementation(async (_text: string, base: any) => ({ ...base, skills: ["brand strategy", "seo"] }));
    render(<Upload isPro />);
    fireEvent.click(await screen.findByRole("button", { name: /Paste plain text/i }));
    fireEvent.change(screen.getByPlaceholderText(/Paste your resume contents here/i), { target: { value: WALK_TEXT } });
    fireEvent.click(screen.getByRole("button", { name: /Parse Pasted Text/i }));
    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));
    await waitFor(() => expect(h.save).toHaveBeenCalled());
    expect(gq.extract, "the Pro branch was not taken, so nothing was merged").toHaveBeenCalled();
    const saved = h.save.mock.calls.at(-1)![0];
    const skills: string[] = (saved.skills || []).map((s: string) => s.toLowerCase());
    for (const skill of ["brand strategy", "paid social", "seo", "content marketing", "email", "analytics", "copywriting"]) {
      expect(skills, `"${skill}" is in the pasted text's SKILLS line and the model dropped it`).toContain(skill);
    }
  });

  it("says it could not find a skills list when the file has none", async () => {
    h.extract.mockResolvedValue(NO_SKILLS_TEXT);
    render(<Upload selectedFile={pick()} isPro />);
    await screen.findByText("Review resume details");
    const note = await screen.findByTestId("skills-empty-note");
    expect(note.textContent).toMatch(/couldn't find a skills list/i);
    expect(ph.phCapture).toHaveBeenCalledWith(
      "resume_parse_zero_skills",
      expect.objectContaining({ surface: "profile", has_skills_heading: false })
    );
  });

  it("says the skills section was there but could not be read, rather than claiming there was none", async () => {
    h.extract.mockResolvedValue(UNREAD_SKILLS_TEXT);
    render(<Upload selectedFile={pick()} isPro />);
    await screen.findByText("Review resume details");
    const note = await screen.findByTestId("skills-empty-note");
    expect(note.textContent).toMatch(/has a skills section, but we couldn't read the skills/i);
    expect(ph.phCapture).toHaveBeenCalledWith(
      "resume_parse_zero_skills",
      expect.objectContaining({ surface: "profile", has_skills_heading: true })
    );
  });
});
