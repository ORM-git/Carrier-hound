/**
 * src/lib/onboarding/resumeGate.ts
 *
 * The mandatory-resume gate for onboarding Step 2 (owner, 11 Dec: "Resume ko mandatory kardo").
 *
 * A resume is required only when Step 2 itself is available. With NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED
 * off there is no upload control at all, so requiring a resume would deadlock onboarding for everyone.
 *
 * What "required" means here, precisely: the user must have a saved resume upload (the same state the
 * card shows as "Resume saved"). A file whose text we could not read still satisfies the gate, because
 * the alternative is refusing a signup over a scanned PDF; the parse status line says plainly that the
 * resume could not be read and that matches fall back to preferences.
 *
 * Pure and edge-safe so the Step 2 component, the page and any server check can share one rule.
 */

/** True when onboarding cannot be finished without a saved resume. */
export function isResumeRequired(step2Enabled: boolean): boolean {
  return step2Enabled === true;
}

/** Whether the Step 2 finish control may be used. Flag off => no gate (there is nothing to upload to). */
export function canFinishOnboarding(step2Enabled: boolean, resumeSaved: boolean): boolean {
  return !isResumeRequired(step2Enabled) || resumeSaved === true;
}

/** Shown above the finish control while the gate is unsatisfied. */
export const RESUME_REQUIRED_HINT =
  "A resume is required to continue. Upload a PDF or DOCX up to 5 MB, or your LinkedIn profile's Save to PDF export.";

/** The finish control's label while the gate is unsatisfied (disabled, so it reads as the next action). */
export const RESUME_REQUIRED_ACTION = "Upload a resume to continue";
