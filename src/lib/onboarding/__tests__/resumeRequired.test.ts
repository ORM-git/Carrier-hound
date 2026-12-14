import { describe, expect, it } from "vitest";
import {
  RESUME_REQUIRED_BODY,
  RESUME_REQUIRED_STEP_HINT,
  RESUME_REQUIRED_TITLE,
  RESUME_UNREADABLE_HINT,
  resumeStepState,
} from "../resumeRequired";

describe("onboarding resume requirement (owner, 14 Dec: the step cannot be skipped)", () => {
  it("no file means the step is not satisfied", () => {
    expect(resumeStepState(false, null)).toBe("missing");
    expect(resumeStepState(false, "parsed")).toBe("missing");
  });

  it("a parsed file satisfies it", () => {
    expect(resumeStepState(true, "parsed")).toBe("ready");
  });

  it("a file we could not read does not satisfy it, whichever half failed", () => {
    expect(resumeStepState(true, "failed")).toBe("unreadable");
    expect(resumeStepState(true, "unavailable")).toBe("unreadable");
    expect(resumeStepState(true, null)).toBe("unreadable");
  });

  it("the dialog explains why instead of offering a way past it", () => {
    expect(RESUME_REQUIRED_TITLE).toBe("Your resume is required");
    expect(RESUME_REQUIRED_BODY).toMatch(/skills, experience, seniority and industry/);
    expect(RESUME_REQUIRED_BODY).toMatch(/cannot be skipped/);
    expect(RESUME_UNREADABLE_HINT).toMatch(/text-based PDF or DOCX/);
    expect(RESUME_REQUIRED_STEP_HINT).toBe("Resume required to continue");
  });
});
