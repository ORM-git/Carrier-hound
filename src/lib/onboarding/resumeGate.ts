/**
 * src/lib/onboarding/resumeGate.ts
 *
 * Server-side answer to "does this account have a resume the scorer can actually use?", for the onboarding
 * completion gate.
 *
 * Owner, 14 Dec: new onboarding cannot be finished without a resume ("New onboarding karne wale he"), because every
 * match score is now the resume compared against the job. The client removes the skip path, and this is what makes
 * that true for a request that never touched the client: /api/onboarding refuses to mark an account onboarded while
 * there is no usable resume on record.
 *
 * A resume can arrive through two doors, and both count:
 *  - /resume writes public.candidate_profiles (confirmed fields),
 *  - onboarding Step 2 writes public.onboarding_resume_uploads (the file) and public.onboarding_resume_profiles
 *    (the fields the feed ranks with).
 * The rule for combining them is the app's existing one (src/lib/resume/presenceRules.ts), not a second copy: a
 * stored file that could not be read is NOT usable, because a score built on it would mean nothing.
 *
 * Failure mode, stated rather than hidden: if the reads themselves fail (database unreachable), this returns
 * "confirmed" and the caller lets the save through. Locking a person out of finishing onboarding because a table
 * could not be read is worse than letting one account through during an outage, and the resume requirement is a
 * product rule, not a security boundary. The failure is logged.
 */

import { presenceFromRows, resumeStateFrom, type OnboardingResumePresence, type ResumePresenceState } from "@/lib/resume/presenceRules";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "onboarding/resumeGate" } });

export type { ResumePresenceState as ResumeGateState };

/** True when the state is a resume the scorer can use ("confirmed"). */
export function isResumeGateOpen(state: ResumePresenceState): boolean {
  return state === "confirmed";
}

/**
 * Reads the resume state for one account. `supabase` must be the admin client: both resume stores are owner-read
 * only, so a user-scoped client answers empty and would lock every reader out.
 */
export async function readResumeGateState(supabase: any, userId: string): Promise<ResumePresenceState> {
  if (!supabase || typeof userId !== "string" || !userId) return "none";

  let candidateConfirmed = false;
  try {
    const { data: candidate, error } = await supabase
      .from("candidate_profiles")
      .select("confirmed_at, skills, experience_json")
      .eq("user_id", userId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) {
      // A pre-soft-delete schema has no deleted_at column; the row itself is still readable.
      const message = String(error.message || "").toLowerCase();
      if (error.code === "42703" || error.code === "PGRST204" || message.includes("deleted_at")) {
        const retry = await supabase
          .from("candidate_profiles")
          .select("confirmed_at, skills, experience_json")
          .eq("user_id", userId)
          .maybeSingle();
        if (retry.error) throw retry.error;
        candidateConfirmed = isUsableCandidate(retry.data);
      } else {
        throw error;
      }
    } else {
      candidateConfirmed = isUsableCandidate(candidate);
    }
  } catch (err) {
    log.warn("Resume gate: candidate_profiles read failed, letting the save through", { error: err });
    return "confirmed";
  }

  let presence: OnboardingResumePresence | null = null;
  try {
    const [uploadRes, profileRes] = await Promise.all([
      supabase.from("onboarding_resume_uploads").select("storage_path").eq("user_id", userId).maybeSingle(),
      supabase
        .from("onboarding_resume_profiles")
        .select("parse_status, source_storage_path")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);
    presence = presenceFromRows(
      uploadRes?.error ? null : uploadRes?.data,
      !uploadRes?.error,
      profileRes?.error ? null : profileRes?.data
    );
  } catch (err) {
    log.warn("Resume gate: onboarding resume read failed, letting the save through", { error: err });
    return "confirmed";
  }

  return resumeStateFrom(candidateConfirmed, presence);
}

/** A confirmed candidate profile, or one that carries the structured fields the scorer reads. */
function isUsableCandidate(candidate: any): boolean {
  if (!candidate) return false;
  if (candidate.confirmed_at) return true;
  const hasSkills = Array.isArray(candidate.skills) && candidate.skills.length > 0;
  const hasExperience = Array.isArray(candidate.experience_json) && candidate.experience_json.length > 0;
  return hasSkills || hasExperience;
}

/** The message the API returns when the gate is closed. The client shows it verbatim. */
export const RESUME_REQUIRED_API_MESSAGE =
  "Upload your resume to finish onboarding. Every match score is built from it, so onboarding cannot be completed without one.";
