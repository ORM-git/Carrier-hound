import { probeWorkAuthRequirementsColumn } from "@/lib/jobs/yearsReadiness";
import type { PreferenceExclusions } from "@/lib/jobs/preferenceExclusions";

/**
 * Server-only degrade guard for the owner 9 Dec exclusions (QA2 r397): the clearance and citizen-only filters read
 * jobs.work_authorization_requirements (migration 20261204e, owner-applied). While that column is missing those two
 * exclusions degrade to no-ops - the feed must never 503 or error on them. The title and staffing exclusions use
 * jobs.title / jobs.company and are unaffected.
 * Cache (QA2 r401): a positive probe is cached for the isolate's lifetime (a column does not disappear); a negative
 * probe is retried after FALSE_RETRY_TTL_MS so a transient error or a just-applied migration is picked up without
 * probing every request. The probed client is always the same service-role admin identity.
 */
let cache: { value: boolean; at: number } | null = null;
const FALSE_RETRY_TTL_MS = 60_000;

export async function resolvePreferenceExclusionsForQuery(
  supabaseAdmin: Parameters<typeof probeWorkAuthRequirementsColumn>[0],
  x: PreferenceExclusions
): Promise<PreferenceExclusions> {
  if (!x.excludeClearance && !x.excludeCitizenOnly) return x;
  const now = Date.now();
  if (cache && (cache.value === true || now - cache.at < FALSE_RETRY_TTL_MS)) {
    return cache.value ? x : { ...x, excludeClearance: false, excludeCitizenOnly: false };
  }
  const probed = await probeWorkAuthRequirementsColumn(supabaseAdmin);
  cache = { value: probed, at: now };
  return probed ? x : { ...x, excludeClearance: false, excludeCitizenOnly: false };
}
