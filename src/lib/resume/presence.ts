/**
 * src/lib/resume/presence.ts
 *
 * Browser read of the two resume doors. The rule itself lives in presenceRules.ts, which the server onboarding
 * check also uses; this module only fetches the rows. The onboarding tables grant SELECT on the owner's own row
 * (20261118, 20261119), so this runs on the user's client like the other profile reads. Every failure reads as
 * "nothing there", never as an error the page shows.
 */

import { createClient } from "@/lib/supabase/client";
import {
  NO_ONBOARDING_RESUME,
  presenceFromRows,
  type OnboardingResumePresence,
} from "@/lib/resume/presenceRules";

export { NO_ONBOARDING_RESUME, presenceFromRows, resumeStateFrom } from "@/lib/resume/presenceRules";
export type { OnboardingResumePresence, ResumePresenceState } from "@/lib/resume/presenceRules";

/**
 * Reads the onboarding store for the signed-in user (or `userId`). Never throws; a missing table, a policy
 * denial or a timeout all read as "no onboarding resume", which is the same answer this had before the two
 * doors were joined. `onReadFailed` is called when that answer rests on a read that did not finish, so a caller that
 * talks to the reader can tell it from a real "nothing there" (row 409).
 */
/**
 * How long the two doors may take before this answers "could not read" rather than waiting.
 *
 * The read had no bound at all (row 504): a dependency that stopped answering left the promise pending forever, so a
 * caller that waits for it never rendered the upload prompt - a reader who genuinely has no resume saw nothing until
 * they reloaded, and nothing on the page suggested it was wrong. Four seconds is long enough that a slow-but-working
 * read still answers with its real value and short enough that a hung one costs a pause rather than a prompt.
 *
 * Not `withResponseDeadline`: that helper logs through the server logger, and this module runs in the browser. The
 * shape is the same one - a budget, an expiry answer of the same type, and the losing branch detached - and the
 * difference is only where a timeout is recorded, which here is the caller's `onReadFailed`.
 */
export const PRESENCE_READ_BUDGET_MS = 4000;

/** Resolves with `work`'s value, or with `onExpire()` once the budget passes. Never leaves a timer behind. */
function withBudget<T>(work: () => Promise<T>, budgetMs: number, onExpire: () => T): Promise<T> {
  return new Promise<T>((resolve) => {
    let answered = false;
    const timer = setTimeout(() => {
      if (answered) return;
      answered = true;
      resolve(onExpire());
    }, budgetMs);
    const settle = (value: T) => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      resolve(value);
    };
    work().then(settle, () => settle(onExpire()));
  });
}

export async function fetchOnboardingResumePresence(
  userId?: string,
  clientOverride?: any,
  onReadFailed?: () => void
): Promise<OnboardingResumePresence> {
  return withBudget(() => readOnboardingResumePresence(userId, clientOverride, onReadFailed), PRESENCE_READ_BUDGET_MS, () => {
    // A read that did not finish is not a reader with no resume: the caller is told so it can say so, which is the
    // half that matters - a timeout alone would turn a hang into the wrong sentence (row 409).
    onReadFailed?.();
    return NO_ONBOARDING_RESUME;
  });
}

async function readOnboardingResumePresence(
  userId?: string,
  clientOverride?: any,
  onReadFailed?: () => void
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

    // A parsed profile row is trusted on its own (presenceFromRows), so a lost pointer matters only without one.
    if (profileRes?.error || (uploadRes?.error && !profileRes?.data)) onReadFailed?.();
    return presenceFromRows(
      uploadRes?.error ? null : uploadRes?.data,
      !uploadRes?.error,
      profileRes?.error ? null : profileRes?.data
    );
  } catch {
    onReadFailed?.();
    return NO_ONBOARDING_RESUME;
  }
}
