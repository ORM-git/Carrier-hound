/**
 * One definition of "how many jobs are live", and the cache in front of it.
 *
 * Two routes asked the same question with the same statement - /api/stats for its authenticated body and
 * /api/jobs/top10 for `totalCorpus` - and between them it ran ~2,800 times a day at 1,128 ms each. The statement
 * itself is the most expensive thing in the database by total execution time (pg_stat_statements, 21 Dec 2026).
 *
 * The statement reads `jobs`, not `jobs_public` (21 Dec): the view is `jobs` plus a per-row plan lookup, so an exact
 * count through it evaluates that lookup for every row and cannot use an index. The number is identical on the table
 * because the view's own filter is `is_active = true`, which this query states itself.
 *
 * The count is a corpus number: no reader's identity, subscription or saved filters enter it, so one value serves
 * every caller and a cached one cannot show one reader another reader's view.
 *
 * Every failure path keeps the answer: a cache miss counts, a cache error is a miss, a count that fails falls back to
 * the last known value while it is recent, and only a failure with nothing known returns null - which the callers
 * already handle the way they did before this existed.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import {
  readCorpusCount,
  readCorpusCountLastGood,
  writeCorpusCount,
} from "@/lib/cache/corpusCountCache";

/** Where the number came from. `none` means there is no number and the caller must decide what to do. */
export type ActiveJobsCountSource = "cache" | "count" | "last-good" | "none";

export interface ActiveJobsCount {
  count: number | null;
  source: ActiveJobsCountSource;
}

/** The count itself, uncached: the one statement both routes used to build by hand. */
export async function countActiveJobs(
  supabase: SupabaseClient
): Promise<{ count: number | null; error: string | null }> {
  const { count, error } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .or(VISIBLE_SOURCE_FILTER)
    .eq("is_active", true)
    .eq("status", "active");
  if (error) return { count: null, error: error.message || "count failed" };
  return { count: typeof count === "number" ? count : null, error: null };
}

/**
 * The count, from the cache when it is fresh and from the database otherwise.
 *
 * A cold cache is the normal path, not an error: it counts and stores. The cache only ever removes work.
 */
export async function getActiveJobsCount(supabase: SupabaseClient): Promise<ActiveJobsCount> {
  const cached = await readCorpusCount();
  if (cached !== null) return { count: cached, source: "cache" };

  const { count, error } = await countActiveJobs(supabase);
  if (!error && count !== null) {
    // The write is inside its own guard: a cache that cannot be written is a missed optimisation, and it must never
    // be the reason a request fails. writeCorpusCount swallows its own errors; this does not rely on that.
    try {
      await writeCorpusCount(count);
    } catch {
      /* the count is still the answer */
    }
    return { count, source: "count" };
  }

  const lastGood = await readCorpusCountLastGood();
  if (lastGood !== null) return { count: lastGood, source: "last-good" };
  return { count: null, source: "none" };
}
