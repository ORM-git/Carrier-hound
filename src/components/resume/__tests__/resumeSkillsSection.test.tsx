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
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: () => null, extractResumeFactsWithGroq: vi.fn() }));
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
  h.extract.mockReset().mockResolvedValue(WALK_TEXT);
  h.save.mockReset().mockResolvedValue(undefined);
  Object.values(ph).forEach((f) => f.mockReset());
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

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
});
