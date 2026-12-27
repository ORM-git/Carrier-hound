/**
 * Task 11 (owner decision for #1150, 4 Dec): server-only, opt-in search filter that drops jobs whose posting STATES
 * "no visa sponsorship" (row 29's `work_authorization_requirements.sponsorship.status === "stated_no"`).
 * - Only with SEARCH_SPONSORSHIP_FILTER_ENABLED (strict "true", default OFF) AND `?excludeSponsorshipNo=true`.
 * - Only on the `jobs` table (service key); `jobs_public` has no such column, so there it is ignored.
 * - Unstated, ambiguous, yes, missing column value (NULL) are all KEPT: only an explicit stated_no is excluded.
 * No UI sends this parameter; no default uses it. Needs migration 20261204e (#1150) applied before the flag is ON.
 */
import { isFlagEnabled } from "@/lib/flags/flags";

export const SPONSORSHIP_FILTER_FLAG = "SEARCH_SPONSORSHIP_FILTER_ENABLED";
export const SPONSORSHIP_FILTER_PARAM = "excludeSponsorshipNo";

const STATUS = "work_authorization_requirements->sponsorship->>status";
// SQL `<>` drops NULL rows, so the is.null branch is what keeps unstated jobs.
export const SPONSORSHIP_NOT_NO_FILTER = `${STATUS}.is.null,${STATUS}.neq.stated_no`;

export function sponsorshipFilterActive(params: URLSearchParams, env: Record<string, string | undefined>, targetTable: string): boolean {
  return targetTable === "jobs" && params.get(SPONSORSHIP_FILTER_PARAM) === "true" && isFlagEnabled(SPONSORSHIP_FILTER_FLAG, env);
}
