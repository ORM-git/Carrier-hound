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
