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

export type ResumeStepState = "ready" | "parsing" | "missing" | "unreadable";

/** The three answers POST /api/onboarding/resume gives about the file it just stored. */
export type ResumeParseStatus = "parsed" | "failed" | "unavailable";

/**
 * Whether the resume step is satisfied.
 *
 * `uploading` is the request in flight. It gets its own state rather than reading as "missing", because the reader
 * who taps Continue a second after choosing a file has done exactly what the step asks and must not be refused: the
 * step waits for the answer and then continues on its own (see OnboardingStep2's pending-continue).
 *
 * `hasFile` is true once the upload response carried a stored file name; `status` is that response's parse summary
 * (null when nothing has been uploaded in this session).
 */
export function resumeStepState(input: {
  uploading: boolean;
  hasFile: boolean;
  status: ResumeParseStatus | null | undefined;
}): ResumeStepState {
  if (input.uploading) return "parsing";
  if (!input.hasFile) return "missing";
  return input.status === "parsed" ? "ready" : "unreadable";
}

/** Copy for the wait, so the reader is told why the step has not moved yet. */
export const RESUME_PARSING_HINT = "Reading your resume - you'll continue automatically when it's done";

/** Dialog copy. One title, one reason, one action: no way past the step. */
export const RESUME_REQUIRED_TITLE = "Your resume is required";
export const RESUME_REQUIRED_BODY =
  "Every match score comes from your resume: we compare your skills, experience, seniority and industry against each job. Without a resume there is no score to show you, so this step cannot be skipped.";
export const RESUME_REQUIRED_ACTION = "Upload my resume";

/** Why a file that was stored still does not count, said to the reader instead of a silent pass. */
export const RESUME_UNREADABLE_HINT =
  "We couldn't read that file, so it can't be matched against jobs yet. Upload a text-based PDF or DOCX - a scan or a photo of your resume has no text to read.";

/** The same message when we know the failure was not a scan: say what happened instead of guessing. */
export const RESUME_UNREADABLE_HINTS: Record<string, string> = {
  scanned_pdf: RESUME_UNREADABLE_HINT,
  no_text:
    "There was no readable text in that file, so it can't be matched against jobs yet. Upload a text-based PDF or DOCX.",
  parse_error:
    "Something went wrong while reading that file, so it can't be matched against jobs yet. Try uploading it again, or upload a text-based PDF or DOCX.",
  not_stored:
    "Your file was saved but what we read from it was not, so it can't be matched against jobs yet. Try uploading it again.",
};

/** One line for the dialog, chosen by the reason the server gave. Never a bare "it failed". */
export function resumeUnreadableHint(reason?: string | null): string {
  if (reason && RESUME_UNREADABLE_HINTS[reason]) return RESUME_UNREADABLE_HINTS[reason];
  return RESUME_UNREADABLE_HINT;
}

/** The one line under the progress bar while the step is unfinished. */
export const RESUME_REQUIRED_STEP_HINT = "Resume required to continue";
