/**
 * Which numbers this account's tour may carry.
 *
 * Owner, 16 Dec 2026 (app chat): "demo demo ka score jo hoga wo dummy rakhna" - and, in the same message, that the
 * follow-up screen comes back after signup with real data. So the same tour runs twice for one account: a dummy one
 * before payment and the resume, a real one after. The mode is a function of the account, never of the request: both
 * the route that mints the tour and the route that records it finished read it from here, so a client cannot ask for
 * real numbers by editing a body or a query.
 *
 * "Real" means the account has a resume of its own that was actually read - the same line src/lib/auth/onboarding.ts
 * draws: a parsed profile belonging to the file currently on record. A failed parse, a file with no parsed profile,
 * or no file at all is not a resume that can score anyone, so those tours stay dummy.
 *
 * A read that fails answers "dummy". That is the one safe direction: the cost is a placeholder score for one tour, and
 * the alternative is printing a number as the reader's own that nothing of theirs produced.
 */
import { presenceFromRows } from "@/lib/resume/presenceRules";

export type DemoScoreMode = "dummy" | "real";

export async function demoScoreModeFor(admin: any, userId: string): Promise<DemoScoreMode> {
  if (!admin || !userId) return "dummy";
  try {
    const [uploadRes, profileRes] = await Promise.all([
      admin.from("onboarding_resume_uploads").select("storage_path").eq("user_id", userId).maybeSingle(),
      admin
        .from("onboarding_resume_profiles")
        .select("parse_status, source_storage_path")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);
    const presence = presenceFromRows(
      uploadRes?.error ? null : uploadRes?.data,
      !uploadRes?.error,
      profileRes?.error ? null : profileRes?.data
    );
    return presence.usable ? "real" : "dummy";
  } catch {
    return "dummy";
  }
}
