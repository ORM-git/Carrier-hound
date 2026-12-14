/**
 * src/lib/onboarding/resumeRequired.ts
 *
 * The onboarding resume rule, in one place.
 *
 * Owner, 14 Dec: the resume step cannot be skipped. He reversed his own 9 Dec "show the score even with no resume"
 * call in the same conversation ("Hamara b same karo mene bola thana resume ko mandatory karane k liye wo karao" -
 * make ours like JobRight, where the score is the resume compared against the job, and make the resume mandatory),
 * then scoped the lock to new onboarding only ("New onboarding karne wale he"): guests keep browsing, accounts that
 * already finished onboarding are not gated.
 *
 * Two rules live here, and nothing else decides them:
 *  1. No file at all -> the step is not finished ("missing").
 *  2. A file we could not read does not satisfy the step either ("unreadable"). A resume that parses to nothing is
 *     indistinguishable from a resume with no skills, and the score built on it would mean nothing - so the reader
 *     is told the file could not be read and asked for one that can, rather than being let through with a number
 *     that is not based on anything.
 *
 * Pure and dependency-free so the component, the API route and the tests can all ask the same question.
 */

export type ResumeStepState = "ready" | "missing" | "unreadable";

/** The three answers POST /api/onboarding/resume gives about the file it just stored. */
export type ResumeParseStatus = "parsed" | "failed" | "unavailable";

/**
 * Whether the resume step is satisfied. `hasFile` is true once the upload response carried a stored file name;
 * `status` is that response's parse summary (null when nothing has been uploaded in this session).
 */
export function resumeStepState(
  hasFile: boolean,
  status: ResumeParseStatus | null | undefined
): ResumeStepState {
  if (!hasFile) return "missing";
  return status === "parsed" ? "ready" : "unreadable";
}

/** Dialog copy. One title, one reason, one action: no way past the step. */
export const RESUME_REQUIRED_TITLE = "Your resume is required";
export const RESUME_REQUIRED_BODY =
  "Every match score comes from your resume: we compare your skills, experience, seniority and industry against each job. Without a resume there is no score to show you, so this step cannot be skipped.";
export const RESUME_REQUIRED_ACTION = "Upload my resume";

/** Why a file that was stored still does not count, said to the reader instead of a silent pass. */
export const RESUME_UNREADABLE_HINT =
  "We couldn't read that file, so it can't be matched against jobs yet. Upload a text-based PDF or DOCX - a scan or a photo of your resume has no text to read.";

/** The one line under the progress bar while the step is unfinished. */
export const RESUME_REQUIRED_STEP_HINT = "Resume required to continue";
