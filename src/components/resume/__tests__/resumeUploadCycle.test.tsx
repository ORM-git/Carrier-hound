// @vitest-environment jsdom
// Keeper, 18 Dec: the `if (reported)` gate had nothing behind it - remove it and 217 tests across 22 files stayed green,
// so the commit's whole subject ("a re-pick that fails does not report a failure it never started") was unasserted.
// This is the invariant as a count: pick a file that fails, pick the same file again so it fails again, and each of the
// three events is still one.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ extract: vi.fn(), parse: vi.fn(), save: vi.fn() }));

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
vi.mock("@/lib/resume/parser", async () => ({
  ...(await vi.importActual<any>("@/lib/resume/parser")),
  extractTextFromFile: h.extract,
  parseResumeText: h.parse,
}));

const ph = vi.hoisted(() => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import Upload from "@/components/resume/ResumeUploadAndConfirm";

const EMPTY = { name: "", email: "", phone: "", headline: "", skills: [], experience: [], education: [], certifications: [], updatedAt: "2026-12-11" };
const calls = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);
/** A fresh File with the SAME identity tuple: this is what a re-pick of the same document looks like. */
const pick = () => new File(["resume"], "resume.pdf", { type: "application/pdf", lastModified: 1_700_000_000_000 });

beforeEach(() => {
  h.extract.mockReset();
  h.parse.mockReset();
  h.save.mockReset().mockResolvedValue(undefined);
  Object.values(ph).forEach((f) => f.mockReset());
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("one upload cycle per picked file", () => {
  it("reports a failure once when the same file is picked again and fails again", async () => {
    h.extract.mockRejectedValue(new Error("Could not extract text"));
    const { rerender } = render(<Upload selectedFile={pick()} isPro />);
    await waitFor(() => expect(calls("resume_upload_failed")).toHaveLength(1));
    expect(calls("resume_upload_started")).toHaveLength(1);

    // The same document picked again: a new File object, the same name/size/lastModified tuple.
    rerender(<Upload selectedFile={pick()} isPro />);
    await waitFor(() => expect(h.extract).toHaveBeenCalledTimes(2));
    // The second cycle runs - the component did the work again - and reports nothing, because this file's cycle
    // already started and already finished.
    expect(calls("resume_upload_started")).toHaveLength(1);
    expect(calls("resume_upload_failed")).toHaveLength(1);
  }, 20000);

  it("reports a completion once when the same file is picked again and parses again", async () => {
    h.extract.mockResolvedValue("A valid resume text with more than forty characters for the parser to read");
    h.parse.mockReturnValue({ profile: { ...EMPTY, name: "Cycle Test" } });
    const { rerender } = render(<Upload selectedFile={pick()} isPro />);
    await waitFor(() => expect(calls("resume_upload_completed")).toHaveLength(1));
    expect(calls("resume_upload_started")).toHaveLength(1);

    rerender(<Upload selectedFile={pick()} isPro />);
    await waitFor(() => expect(h.extract).toHaveBeenCalledTimes(2));
    expect(calls("resume_upload_started")).toHaveLength(1);
    expect(calls("resume_upload_completed")).toHaveLength(1);
  }, 20000);
});
