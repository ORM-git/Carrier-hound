/**
 * src/lib/resume/presence.ts
 *
 * One answer to "does this account have a resume", across both doors that can produce one:
 *   - the Resume page writes public.candidate_profiles (rich fields, confirmed by the user);
 *   - onboarding Step 2 writes public.onboarding_resume_uploads (the file) and
 *     public.onboarding_resume_profiles (the parsed fields the feed ranks with).
 *
 * The feed ranks from the onboarding store (loadResumeProfileForRanking) while the job detail read only the
 * candidate store, so a user who uploaded at onboarding was scored by a resume the page told them they did not
 * have. This reads both and answers once. Reads only: no migration, no second write, no change to either store.
 *
 * The onboarding tables grant SELECT on the owner's own row (20261118, 20261119), so this runs on the user's
 * client like the other profile reads. Every failure reads as "nothing there", never as an error the page shows.
 */

import { createClient } from "@/lib/supabase/client";

export type ResumePresenceState = "confirmed" | "unconfirmed" | "none";

export interface OnboardingResumePresence {
  /** A file is on record for this user (the pointer row, or a parsed/failed profile row). */
  hasUpload: boolean;
  /** The parsed profile is the one belonging to the current file, so the feed is ranking with it. */
  usable: boolean;
  /** The stored file's path, when one is on record. Used as the "file exists" flag on the Resume page. */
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
 * Reads the onboarding store for the signed-in user (or `userId`). Never throws; a missing table, a policy
 * denial or a timeout all read as "no onboarding resume", which is the same answer this had before the two
 * doors were joined.
 */
export async function fetchOnboardingResumePresence(
  userId?: string,
  clientOverride?: any
): Promise<OnboardingResumePresence> {
  try {
    const supabase = clientOverride || createClient();
    let resolvedUserId = userId;
    if (!resolvedUserId) {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      resolvedUserId = session?.user?.id;
    }
    if (!resolvedUserId) return NO_ONBOARDING_RESUME;

    const [uploadRes, profileRes] = await Promise.all([
      supabase
        .from("onboarding_resume_uploads")
        .select("storage_path")
        .eq("user_id", resolvedUserId)
        .maybeSingle(),
      supabase
        .from("onboarding_resume_profiles")
        .select("parse_status, source_storage_path")
        .eq("user_id", resolvedUserId)
        .maybeSingle(),
    ]);

    const pointer = uploadRes?.error ? null : uploadRes?.data?.storage_path ?? null;
    const pointerReadable = !uploadRes?.error;
    const row = profileRes?.error ? null : profileRes?.data ?? null;

    // The profile row is only trustworthy for the file it was parsed from. When the pointer table cannot be
    // read, fall back to the row itself rather than discarding a parsed resume on an unrelated failure.
    const belongsToCurrentFile = !row
      ? false
      : !pointerReadable
        ? true
        : Boolean(pointer) && row.source_storage_path === pointer;

    const usable = Boolean(row && row.parse_status === "parsed" && belongsToCurrentFile);
    const storagePath = pointer ?? (belongsToCurrentFile ? row?.source_storage_path ?? null : null);

    return {
      hasUpload: Boolean(storagePath) || Boolean(row),
      usable,
      storagePath,
    };
  } catch {
    return NO_ONBOARDING_RESUME;
  }
}
