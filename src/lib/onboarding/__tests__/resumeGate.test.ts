import { describe, expect, it } from "vitest";
import {
  canFinishOnboarding,
  isResumeRequired,
  RESUME_REQUIRED_ACTION,
  RESUME_REQUIRED_HINT,
} from "../resumeGate";

describe("mandatory resume gate", () => {
  it("requires a resume only when Step 2 (the upload) is available", () => {
    expect(isResumeRequired(true)).toBe(true);
    expect(isResumeRequired(false)).toBe(false);
  });

  it("cannot finish without a saved resume while the gate applies", () => {
    expect(canFinishOnboarding(true, false)).toBe(false);
    expect(canFinishOnboarding(true, true)).toBe(true);
  });

  it("never blocks onboarding when the upload does not exist (flag off)", () => {
    expect(canFinishOnboarding(false, false)).toBe(true);
    expect(canFinishOnboarding(false, true)).toBe(true);
  });

  it("keeps the disabled control's label and hint in one place", () => {
    expect(RESUME_REQUIRED_ACTION).toBe("Upload a resume to continue");
    expect(RESUME_REQUIRED_HINT).toMatch(/required/i);
    expect(RESUME_REQUIRED_HINT).toMatch(/PDF or DOCX/);
  });
});
