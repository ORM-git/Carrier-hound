import { describe, expect, it } from "vitest";
import {
  RESUME_REQUIRED_BODY,
  RESUME_REQUIRED_STEP_HINT,
  RESUME_REQUIRED_TITLE,
  RESUME_UNREADABLE_HINT,
  resumeStepState,
  resumeUnreadableHint,
} from "../resumeRequired";

describe("onboarding resume requirement (owner, 14 Dec: the step cannot be skipped)", () => {
  it("no file means the step is not satisfied", () => {
    expect(resumeStepState({ uploading: false, hasFile: false, status: null })).toBe("missing");
    expect(resumeStepState({ uploading: false, hasFile: false, status: "parsed" })).toBe("missing");
  });

  it("a parsed file satisfies it", () => {
    expect(resumeStepState({ uploading: false, hasFile: true, status: "parsed" })).toBe("ready");
  });

  it("an upload in flight is its own state: not missing, not an error, just not answered yet", () => {
    expect(resumeStepState({ uploading: true, hasFile: false, status: null })).toBe("parsing");
    // Even if a previous file was saved, a replacement still being read is a wait, not a pass or a refusal.
    expect(resumeStepState({ uploading: true, hasFile: true, status: "parsed" })).toBe("parsing");
  });

  it("a file we could not read does not satisfy it, whichever half failed", () => {
    expect(resumeStepState({ uploading: false, hasFile: true, status: "failed" })).toBe("unreadable");
    expect(resumeStepState({ uploading: false, hasFile: true, status: "unavailable" })).toBe("unreadable");
    expect(resumeStepState({ uploading: false, hasFile: true, status: null })).toBe("unreadable");
  });

  it("says what actually went wrong, not just that it failed", () => {
    expect(resumeUnreadableHint("scanned_pdf")).toMatch(/scanned image|photo/);
    expect(resumeUnreadableHint("no_text")).toMatch(/no readable text/);
    expect(resumeUnreadableHint("parse_error")).toMatch(/went wrong while reading/);
    expect(resumeUnreadableHint("not_stored")).toMatch(/was saved but what we read from it was not/);
    expect(resumeUnreadableHint(null)).toBe(RESUME_UNREADABLE_HINT);
  });

  it("the dialog explains why instead of offering a way past it", () => {
    expect(RESUME_REQUIRED_TITLE).toBe("Your resume is required");
    expect(RESUME_REQUIRED_BODY).toMatch(/skills, experience, seniority and industry/);
    expect(RESUME_REQUIRED_BODY).toMatch(/cannot be skipped/);
    expect(RESUME_UNREADABLE_HINT).toMatch(/text-based PDF or DOCX/);
    expect(RESUME_REQUIRED_STEP_HINT).toBe("Resume required to continue");
  });
});
