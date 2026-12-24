/**
 * Record what a rendered job list actually served.
 *
 * Why: "every shown job has all details filled" was unmeasurable on 22 Dec 2026. page_views records the URL of a list
 * page and never the ids inside it, so nothing knew which jobs a reader had seen, and extraction could only be driven
 * by ingestion. This is the write that makes "shown" a fact.
 *
 * Rules it keeps:
 * - One insert per rendered page. The per-job rollup is a trigger in the database, not a second round trip.
 * - It never throws and is never awaited by the caller: a feed must render whether or not a log row lands. A lost log
 *   row costs one job's early extraction, not a reader's page.
 * - Ids are filtered to UUID shape and de-duplicated here, so a malformed row cannot make the whole insert fail.
 */
export const SERVED_BATCH_MAX = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID-shaped, de-duplicated, capped. Anything else is dropped rather than passed to the database. */
export function sanitiseServedIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string") continue;
    const id = value.trim().toLowerCase();
    if (!UUID.test(id)) continue;
    seen.add(id);
    if (seen.size >= SERVED_BATCH_MAX) break;
  }
  return [...seen];
}

export interface ServedBatch {
  jobIds: unknown;
  surface?: string;
  userId?: string | null;
  anonymousId?: string | null;
  path?: string | null;
}

export async function recordServedJobs(batch: ServedBatch): Promise<void> {
  const jobIds = sanitiseServedIds(batch.jobIds);
  if (!jobIds.length) return;
  try {
    // Imported here, not at module load: the server client pulls @supabase/ssr, and a pure module that a cell can
    // import without a database client is worth more than a tidier import line (the same reason the transports moved
    // out of the worker on 22 Dec).
    const { createAdminClient } = await import("@/lib/supabase/server");
    const supabase = await createAdminClient();
    const { error } = await supabase.from("served_jobs").insert({
      job_ids: jobIds,
      surface: batch.surface ?? "feed",
      user_id: batch.userId ?? null,
      anonymous_id: batch.anonymousId ?? null,
      path: batch.path ?? null,
    });
    if (error) console.warn("[served-jobs] insert failed:", error.message);
  } catch (err) {
    console.warn("[served-jobs] insert threw:", (err as Error).message);
  }
}
