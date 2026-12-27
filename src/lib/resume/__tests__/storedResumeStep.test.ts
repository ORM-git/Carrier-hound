/**
 * Row 405: step 2 asks an account to upload the resume it already owns.
 *
 * The prefill used to live inside the completed branch of the page's mount effect, so an account with a parsed,
 * confirmed resume that does not read as completed never reached it. These are the three states that separated the
 * question "should this reader be bounced to /jobs" from "does this reader have a resume to open on".
 *
 * The page's own cell for this could not run inside a test worker's memory (it died with `Ineffective mark-compacts
 * near heap limit` at any heap the reviewer tried), so the decision is exported and tested directly;
 * finishSyncWiring.test.tsx still covers the page's redirect.
 */
import { describe, expect, it } from "vitest";
import { decideStoredResumeStep, type OnboardingResumePresence } from "@/lib/resume/presenceRules";

const stored: OnboardingResumePresence = {
  hasUpload: true,
  usable: true,
  storagePath: "resumes/9f2c/cv.pdf",
};

describe("decideStoredResumeStep", () => {
  it("opens on a confirmed resume when the completion marker is not set", () => {
    const d = decideStoredResumeStep({
      isCompleted: null,
      isEditMode: false,
      onboardingActive: true,
      candidateConfirmed: true,
      presence: stored,
    });
    expect(d.bounceToFeed).toBe(false);
    expect(d.prefill).toEqual({ name: "cv.pdf", parse: { status: "parsed" } });
  });

  it("bounces a completed account with a confirmed resume to the feed", () => {
    const d = decideStoredResumeStep({
      isCompleted: true,
      isEditMode: false,
      onboardingActive: true,
      candidateConfirmed: true,
      presence: stored,
    });
    expect(d.bounceToFeed).toBe(true);
    expect(d.prefill).toEqual({ name: "cv.pdf", parse: { status: "parsed" } });
  });

  it("keeps a completed account with no resume on the step instead of circling back", () => {
    const d = decideStoredResumeStep({
      isCompleted: true,
      isEditMode: false,
      onboardingActive: true,
      candidateConfirmed: false,
      presence: null,
    });
    expect(d.bounceToFeed).toBe(false);
    expect(d.prefill).toBeNull();
  });

  it("keeps an unconfirmed file on the step, with its parse failure", () => {
    const d = decideStoredResumeStep({
      isCompleted: false,
      isEditMode: false,
      onboardingActive: true,
      candidateConfirmed: false,
      presence: { hasUpload: true, usable: false, storagePath: "resumes/9f2c/old.docx" },
    });
    expect(d.bounceToFeed).toBe(false);
    expect(d.prefill).toEqual({ name: "old.docx", parse: { status: "failed", reason: "parse_error" } });
  });
});
