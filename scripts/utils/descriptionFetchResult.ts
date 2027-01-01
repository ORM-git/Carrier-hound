/**
 * Writes `jobs.description_fetch_result`: how the last request for a posting's own page ended (row 335).
 *
 * A pass of its own after the board's rows are written, and never part of them: the column is a fact about the fetch and
 * not about the posting, so it must not make an unchanged row look changed, and failing to record it must not fail a job.
 * Only rows whose value differs are touched. The column is migration 20270101m, and callers probe for it first.
 */
import type { DescriptionFetchResult } from '../adapters/types';

export const DESCRIPTION_FETCH_RESULT_COLUMN = 'description_fetch_result';
const BATCH = 100;

export function countDescriptionResults(results: ReadonlyMap<string, DescriptionFetchResult> | undefined): Record<DescriptionFetchResult, number> {
  const counts = { ok: 0, empty: 0, failed: 0 };
  for (const result of results?.values() ?? []) counts[result]++;
  return counts;
}

/** Returns the first error message, or null. */
export async function writeDescriptionFetchResults(
  supabase: any,
  sourceId: string,
  results: ReadonlyMap<string, DescriptionFetchResult>
): Promise<string | null> {
  let firstError: string | null = null;
  for (const result of ['ok', 'empty', 'failed'] as const) {
    const ids = [...results].filter(([, value]) => value === result).map(([id]) => id);
    for (let i = 0; i < ids.length; i += BATCH) {
      const { error } = await supabase
        .from('jobs')
        .update({ [DESCRIPTION_FETCH_RESULT_COLUMN]: result })
        .eq('source_id', sourceId)
        .in('source_job_id', ids.slice(i, i + BATCH))
        .or(`${DESCRIPTION_FETCH_RESULT_COLUMN}.is.null,${DESCRIPTION_FETCH_RESULT_COLUMN}.neq.${result}`);
      if (error) firstError ??= error.message;
    }
  }
  return firstError;
}
