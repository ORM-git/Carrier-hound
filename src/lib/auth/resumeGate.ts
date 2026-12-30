/**
 * src/lib/auth/resumeGate.ts
 *
 * The resume half of the feed gate.
 *
 * Owner, 12 Dec 2026 (app chat): "Resume ko mandatory kardo then resume parsing karo" - the feed is built from the
 * resume, so an account cannot reach it without one. Until now the only thing that asked was the onboarding screen's
 * own Finish dialog, which is a client-side check: a reader who typed /jobs, or whose parse had failed but whose file
 * was on record, was served the feed with nothing to score.
 *
 * This module is the server's answer, and it is deliberately shaped like the two gates that already sit in the
 * middleware (onboarding and paid):
 *
 *   "present"      - a resume the scorer can actually read is on record. Two doors count, because the product has
 *                    two: the Resume page writes public.candidate_profiles, onboarding Step 2 writes
 *                    public.onboarding_resume_uploads + public.onboarding_resume_profiles.
 *   "missing"      - both reads answered and neither has a readable resume. A file that was stored but could not be
 *                    parsed is "missing", not "present": a resume that yields no fields scores nothing, which is the
 *                    exact state this gate exists to stop. The reader is sent back to the resume step, which is where
 *                    the honest "we could not read this file" line lives.
 *   "unknown"      - a read failed. Callers must fail open, exactly as the other gates do (owner rule, 10 Dec: never
 *                    a 503, and a database blip must not stand between a paying reader and their own account).
 *   "unconfigured" - the deploy has no service-role client, so the read never ran. It fails open like "unknown" but is
 *                    a deploy fault, and the caller reports it as one.
 */
import { presenceFromRows } from "@/lib/resume/presenceRules";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "auth/resumeGate" } });

export type ResumeGateState = "present" | "missing" | "dismissed" | "unknown" | "unconfigured";

/** The row that has no `deleted_at` column is the only one read without the filter (same rule as auth/onboarding). */
function isMissingDeletedAtColumn(error: any): boolean {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  return (error.code === "42703" || error.code === "PGRST204") && msg.includes("deleted_at");
}

/**
 * Does the candidate store hold a resume the scorer can read?
 *
 * `confirmed_at` is what the Resume page's "Confirm & save" writes, and it is what the feed reads. The other three
 * are the legacy shapes the onboarding evaluator already accepts (a row saved before confirmation existed), kept so a
 * reader who really does have parsed fields is not sent back to upload a resume they already gave us.
 */
async function candidateStoreHasResume(supabase: any, userId: string): Promise<boolean | null> {
  const read = await supabase
    .from("candidate_profiles")
    .select("user_id, confirmed_at, skills, raw_resume_text, experience_json, deleted_at")
    .eq("user_id", userId)
    .is("deleted_at", null)
    .maybeSingle();
  if (read.error && !isMissingDeletedAtColumn(read.error)) return null;
  let row = read.error ? null : read.data;
  if (read.error) {
    const legacy = await supabase
      .from("candidate_profiles")
      .select("user_id, confirmed_at, skills, raw_resume_text, experience_json")
      .eq("user_id", userId)
      .maybeSingle();
    if (legacy.error) return null;
    row = legacy.data;
  }
  if (!row) return false;
  return Boolean(
    row.confirmed_at ||
      (Array.isArray(row.skills) && row.skills.length > 0) ||
      (row.raw_resume_text && String(row.raw_resume_text).trim().length > 0) ||
      (Array.isArray(row.experience_json) && row.experience_json.length > 0)
  );
}

/**
 * Reads both doors. Never throws: a failure is "unknown", which every caller treats as "do not block".
 */
/**
 * Did this reader delete their own resume? True only when `resume_dismissed_at` is set. A missing column (a deploy
 * before migration 20261230f) or a failed read answers false, which keeps today's behaviour: onboarding, not the feed.
 */
async function resumeWasDismissed(adminClient: any, userId: string): Promise<boolean> {
  try {
    const { data, error } = await adminClient
      .from("user_preferences")
      .select("resume_dismissed_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return false;
    return Boolean(data?.resume_dismissed_at);
  } catch {
    return false;
  }
}

export async function evaluateResumeGate(
  adminClient: any,
  userId: string | null | undefined
): Promise<ResumeGateState> {
  if (!adminClient) {
    log.error("resume gate has no service-role client; the deploy cannot gate and is failing open", {
      consequence: "an account with no readable resume is served the feed",
    });
    return "unconfigured";
  }
  if (!userId || typeof userId !== "string") return "unknown";

  try {
    const [candidateHasResume, uploadRes, profileRes] = await Promise.all([
      candidateStoreHasResume(adminClient, userId),
      adminClient.from("onboarding_resume_uploads").select("storage_path").eq("user_id", userId).maybeSingle(),
      adminClient
        .from("onboarding_resume_profiles")
        .select("parse_status, source_storage_path")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);

    // One unreadable source does not decide the answer: the other door may hold the resume.
    const candidateUnreadable = candidateHasResume === null;
    if (candidateHasResume === true) return "present";

    const presence = presenceFromRows(
      uploadRes?.error ? null : uploadRes?.data,
      !uploadRes?.error,
      profileRes?.error ? null : profileRes?.data
    );
    if (presence.usable) return "present";

    const onboardingUnreadable = Boolean(uploadRes?.error || profileRes?.error);
    if (candidateUnreadable || onboardingUnreadable) {
      log.warn("resume gate could not read every source; failing open", {
        candidateUnreadable,
        onboardingUnreadable,
      });
      return "unknown";
    }
    // No resume anywhere. If the reader removed it themselves, that is an answer rather than an unfinished account:
    // the page is served and the feed is simply unpersonalised. Read behind a probe, so a deploy before the migration
    // sees "no dismissal recorded" and behaves exactly as it does today.
    if (await resumeWasDismissed(adminClient, userId)) return "dismissed";
    return "missing";
  } catch (err: any) {
    log.warn("resume gate read threw; failing open", { error: err?.message });
    return "unknown";
  }
}

/**
 * Where an account with no readable resume is sent: the onboarding resume step, carrying the destination so Finish
 * hands the reader back to where they were going. The `requireResume` flag is the same one the demo funnel uses, so
 * this arrival lands on the screen that already refuses to finish without a resume rather than a second mechanism.
 */
export function resumeStepRedirectFor(destination: string): string {
  const safe = destination.startsWith("/") ? destination : "/jobs";
  return `/onboarding?step=2&requireResume=1&next=${encodeURIComponent(safe)}`;
}
