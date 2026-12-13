// @vitest-environment jsdom
// Owner report 11 Dec: a signed-in user uploaded a resume, the profile write failed, and the only trace was a
// console.warn - the page then showed the empty "Add your resume" card with no error anywhere. This proves the
// failure is visible in the flow that produced it. Remove the setSaveError call in ResumeUploadAndConfirm and
// this test goes red.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  save: vi.fn(),
  extract: vi.fn(),
  parse: vi.fn(),
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => (
    <a href={href} {...p}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/ai/groq", () => ({ getGroqApiKey: () => null, extractResumeFactsWithGroq: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: h.save,
  getLatestResumeFile: async () => null,
}));
vi.mock("@/lib/resume/parser", async () => ({
  ...(await vi.importActual<any>("@/lib/resume/parser")),
  extractTextFromFile: h.extract,
  parseResumeText: h.parse,
}));

import Upload from "@/components/resume/ResumeUploadAndConfirm";

const empty = {
  name: "",
  email: "",
  phone: "",
  headline: "",
  skills: [],
  experience: [],
  education: [],
  certifications: [],
  updatedAt: "2026-12-11",
};

beforeEach(() => {
  h.save.mockReset();
  h.extract.mockReset();
  h.parse.mockReset();
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("a resume save that fails", () => {
  it("says so where the user pressed the button instead of failing silently", async () => {
    h.extract.mockResolvedValue("A valid resume text with more than forty characters for the parser to read");
    h.parse.mockReturnValue({ profile: { ...empty, name: "Failure Test" } });
    h.save.mockRejectedValue(new Error("Your resume could not be saved: permission denied for table candidate_profiles"));

    render(<Upload selectedFile={new File(["resume"], "resume.txt", { type: "text/plain" })} reviewOnly isPro />);

    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));

    const alert = await screen.findByTestId("resume-save-failed");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("permission denied for table candidate_profiles");
    expect(screen.queryByText("Resume saved.")).toBeNull();
  });

  it("shows a plain message when the failure carries none", async () => {
    h.extract.mockResolvedValue("A valid resume text with more than forty characters for the parser to read");
    h.parse.mockReturnValue({ profile: { ...empty, name: "Failure Test" } });
    h.save.mockRejectedValue({});

    render(<Upload selectedFile={new File(["resume"], "resume.txt", { type: "text/plain" })} reviewOnly isPro />);

    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));

    const alert = await screen.findByTestId("resume-save-failed");
    expect(alert.textContent).toContain("We could not save your resume");
  });

  it("clears the failure once a later save succeeds", async () => {
    h.extract.mockResolvedValue("A valid resume text with more than forty characters for the parser to read");
    h.parse.mockReturnValue({ profile: { ...empty, name: "Retry Test" } });
    h.save.mockRejectedValueOnce(new Error("network down")).mockResolvedValueOnce(undefined);

    render(<Upload selectedFile={new File(["resume"], "resume.txt", { type: "text/plain" })} reviewOnly isPro />);

    await screen.findByText("Review resume details");
    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));
    await screen.findByTestId("resume-save-failed");

    fireEvent.click(screen.getByRole("button", { name: "Confirm & save" }));
    await waitFor(() => expect(screen.queryByTestId("resume-save-failed")).toBeNull());
  });
});
