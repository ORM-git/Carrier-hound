/**
 * src/lib/resume/presenceRules.ts
 *
 * The rule for "does this account have a resume", with no client and no I/O, so the browser read
 * (src/lib/resume/presence.ts) and the server onboarding check (src/lib/auth/onboarding.ts) share one definition.
 *
 * A resume can arrive through two doors: the Resume page writes public.candidate_profiles, onboarding Step 2
 * writes public.onboarding_resume_uploads (the file) and public.onboarding_resume_profiles (the parsed fields
 * the feed ranks with). The feed ranked from the onboarding store while the job detail read only the candidate
 * store, so a user who uploaded at onboarding was scored by a resume the page told them they did not have.
 */

import type { WorkExperienceItem } from "./types";

export type ResumePresenceState = "confirmed" | "unconfirmed" | "none";

export interface OnboardingResumePresence {
  /** A file is on record for this user (the pointer row, or a parsed/failed profile row). */
  hasUpload: boolean;
  /** The parsed profile is the one belonging to the current file, so the feed is ranking with it. */
  usable: boolean;
  /** The stored file's path, when one is on record. */
  storagePath: string | null;
}

export const NO_ONBOARDING_RESUME: OnboardingResumePresence = {
  hasUpload: false,
  usable: false,
  storagePath: null,
};

/**
 * The state the job detail and the feed draw from. A resume uploaded at either door counts as a resume:
 * confirmed means "we have structured fields we score with", unconfirmed means "we have a file we could not
 * use", none means there is nothing on record.
 */
export function resumeStateFrom(
  candidateConfirmed: boolean,
  onboarding: OnboardingResumePresence | null | undefined
): ResumePresenceState {
  if (candidateConfirmed) return "confirmed";
  const o = onboarding ?? NO_ONBOARDING_RESUME;
  if (o.usable) return "confirmed";
  if (o.hasUpload) return "unconfirmed";
  return "none";
}

/**
 * The rule applied to rows already read. `uploadReadable` is false when the pointer table could not be read at
 * all, in which case the profile row is trusted on its own rather than discarding a parsed resume over an
 * unrelated failure.
 */
export function presenceFromRows(
  upload: { storage_path?: string | null } | null | undefined,
  uploadReadable: boolean,
  profile: { parse_status?: string | null; source_storage_path?: string | null } | null | undefined
): OnboardingResumePresence {
  const pointer = upload?.storage_path ?? null;
  const row = profile ?? null;

  // The profile row is only trustworthy for the file it was parsed from.
  const belongsToCurrentFile = !row
    ? false
    : !uploadReadable
      ? true
      : Boolean(pointer) && row.source_storage_path === pointer;

  const usable = Boolean(row && row.parse_status === "parsed" && belongsToCurrentFile);
  const storagePath = pointer ?? (belongsToCurrentFile ? row?.source_storage_path ?? null : null);

  return {
    hasUpload: Boolean(storagePath) || Boolean(row),
    usable,
    storagePath,
  };
}

/**
 * The roles of an onboarding parse as profile entries. The parse stores titles only, so the company, the dates and the
 * bullets stay empty for the reader to fill.
 */
export function experienceFromTitles(titles: unknown): WorkExperienceItem[] {
  return (Array.isArray(titles) ? titles : [])
    .filter((title): title is string => typeof title === "string" && title.trim().length > 0)
    .map((title, i) => ({ id: `exp-onboarding-${i + 1}`, role: title.trim(), company: "", startDate: "", endDate: "", bullets: [], needsReview: true }));
}

/**
 * What onboarding step 2 does about the resume an account already owns, and which store it opens on.
 *
 * Row 405 (owner, 26 Dec 2026): the two resume reads lived inside `if (isCompleted && !isEditMode)`, so an account that
 * owned a parsed, confirmed resume but did not read as completed was asked to upload the resume it already had. The
 * prefill had been gated on a verdict about a different question - should this reader be bounced to /jobs - and a reader
 * in that broken shape is exactly the one who has to stay on the step.
 *
 * The decision is exported rather than left inside the page's mount effect so it can be tested as a decision: the page's
 * own cell for it could not run inside a test worker's memory (see the PR), and a cell that only passes with a bigger
 * heap is not evidence. `finishSyncWiring.test.tsx` keeps the page-level coverage of the redirect itself.
 */
export type StoredResumeStepDecision = {
  /** The reader belongs on the feed rather than on step 2. */
  bounceToFeed: boolean;
  /** The file step 2 opens on, or null when it has to ask for an upload. */
  prefill: { name: string; parse: { status: "parsed" } | { status: "failed"; reason: "parse_error" } } | null;
};

export function decideStoredResumeStep(input: {
  /** The onboarding completion marker: true, false, or null/undefined when it was not readable. */
  isCompleted: boolean | null | undefined;
  isEditMode: boolean;
  onboardingActive: boolean;
  /** candidate_profiles.confirmed_at is set - the store the scorer reads. */
  candidateConfirmed: boolean;
  presence: OnboardingResumePresence | null | undefined;
}): StoredResumeStepDecision {
  const presence = input.presence ?? NO_ONBOARDING_RESUME;
  const ready = resumeStateFrom(input.candidateConfirmed, presence) === "confirmed";
  // A finished profile with no readable resume is sent here by the feed gate, so it must not be bounced straight back
  // to /jobs - that circle is what the feed gate's own comment calls out. The resume step is the screen it needs.
  const bounceToFeed = input.isCompleted && !input.isEditMode ? !input.onboardingActive || ready : !input.onboardingActive;
  let prefill: StoredResumeStepDecision["prefill"] = null;
  if (presence.hasUpload && presence.storagePath) {
    const name = presence.storagePath.split("/").pop() || "Your resume";
    prefill = { name, parse: presence.usable ? { status: "parsed" } : { status: "failed", reason: "parse_error" } };
  }
  return { bounceToFeed, prefill };
}
