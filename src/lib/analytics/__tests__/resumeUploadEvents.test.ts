// @vitest-environment jsdom
// Owner, 18 Dec (analytics spec item 2): a failure and a success are different questions, so they are different events,
// and a picked file is one upload rather than one per route it arrives by (change, drop, restored pick).
import { beforeEach, describe, expect, it, vi } from "vitest";

const ph = vi.hoisted(() => ({ phCapture: vi.fn() }));
vi.mock("@/lib/analytics/posthog", () => ph);

import { resumePickKey, resumeUploadCompleted, resumeUploadFailed, resumeUploadStarted } from "@/lib/analytics/resumeUploadEvents";

const file = (name = "cv.pdf", size = 1234, lastModified = 1_700_000_000_000, type = "application/pdf") =>
  ({ name, size, lastModified, type }) as unknown as File;

const calls = (name: string) => ph.phCapture.mock.calls.filter(([e]) => e === name);

beforeEach(() => ph.phCapture.mockReset());

describe("the resume upload events", () => {
  it("reports one start per picked file, whichever route the same file arrives by", () => {
    const seen = new Set<string>();
    const picked = file();
    expect(resumeUploadStarted(picked, "profile", seen)).toBe(true);
    // The same bytes through a change event, a drop and the restored pick are one upload, not three.
    expect(resumeUploadStarted(file(), "profile", seen)).toBe(false);
    expect(resumeUploadStarted(file(), "onboarding", seen)).toBe(false);
    expect(calls("resume_upload_started")).toHaveLength(1);
    expect(calls("resume_upload_started")[0][1]).toEqual({ file_type: "application/pdf", file_size_bytes: 1234, surface: "profile" });
  });

  it("treats a different file as a different upload", () => {
    const seen = new Set<string>();
    resumeUploadStarted(file(), "profile", seen);
    // Same name, different bytes: that is a second pick and must be reported as one.
    expect(resumeUploadStarted(file("cv.pdf", 999), "profile", seen)).toBe(true);
    // Same name and size, different timestamp: also a different file, which is why the tuple has three parts.
    expect(resumeUploadStarted(file("cv.pdf", 1234, 1_700_000_000_001), "profile", seen)).toBe(true);
    expect(calls("resume_upload_started")).toHaveLength(3);
  });

  it("carries the parse result on success and the shown reason on failure", () => {
    resumeUploadCompleted(true, "onboarding");
    resumeUploadCompleted(false, "profile");
    resumeUploadFailed("Couldn't upload your resume.", "application/pdf", "onboarding");
    expect(calls("resume_upload_completed").map(([, p]) => p)).toEqual([
      { parsed_ok: true, surface: "onboarding" },
      { parsed_ok: false, surface: "profile" },
    ]);
    expect(calls("resume_upload_failed")[0][1]).toEqual({
      reason: "Couldn't upload your resume.",
      surface: "onboarding",
      file_type: "application/pdf",
    });
  });

  it("keys the tuple the profile sources already key their render on", () => {
    expect(resumePickKey(file("a.pdf", 10, 20))).toBe("a.pdf\u000020\u000010");
  });
});
