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

/** One try of the read, for a caller that can say "could not read". The other resume read has the same bound (storage.ts). */
export const PRESENCE_READ_BOUND_MS = 4000;

/**
 * Reads the onboarding store for the signed-in user (or `userId`). Never throws; a missing table, a policy
 * denial or a timeout all read as "no onboarding resume", which is the same answer this had before the two
 * doors were joined. `onReadFailed` is called when that answer rests on a read that did not finish, so a caller that
 * talks to the reader can tell it from a real "nothing there" (row 409).
 *
 * Row 504: that caller also gets an answer in bounded time. A read that hangs is asked once more, and if that one hangs
 * too it counts as a read that failed. Without the bound a reader with no resume stayed on "loading" until a reload.
 * A caller that passes no `onReadFailed` keeps the wait it had: it would take the end of the wait for "no resume".
 */
export async function fetchOnboardingResumePresence(
  userId?: string,
  clientOverride?: any,
  onReadFailed?: () => void
): Promise<OnboardingResumePresence> {
  if (!onReadFailed) return readPresence(userId, clientOverride);
  for (let attempt = 0; attempt < 2; attempt++) {
    let failed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answer = await Promise.race([
      readPresence(userId, clientOverride, () => { failed = true; }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), PRESENCE_READ_BOUND_MS); }),
    ]);
    clearTimeout(timer);
    if (answer) {
      if (failed) onReadFailed();
      return answer;
    }
  }
  onReadFailed();
  return NO_ONBOARDING_RESUME;
}

async function readPresence(userId?: string, clientOverride?: any, onReadFailed?: () => void): Promise<OnboardingResumePresence> {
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
