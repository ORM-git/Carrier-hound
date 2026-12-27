/**
 * The invariant between public.job_function_tags (the truth) and public.jobs.job_function_category (the rank-1 mirror
 * search reads). The SQL that answers it is public.job_function_tag_parity(boolean); this module is the comparison and
 * the words, kept pure so it can be tested without a database.
 *
 * Each failure is phrased as what a reader sees, because "25,787 mismatches" is a number and "25,787 rows are
 * invisible to a category filter" is the reason anyone should stop what they are doing.
 */

export type TagParityRow = { check_name: string; mismatches: number | string | null };

export type TagParityResult = { ok: boolean; failures: string[]; notRun: string[] };

/** What each direction means to a reader when it is non-zero. */
export const TAG_PARITY_READER_IMPACT: Record<string, string> = {
  active_category_without_tag:
    "active rows show a category on their card but are invisible to a category filter, because the filter reads the tag table and they have no rank-1 tag",
  tag_without_category:
    "rank-1 tags point at jobs with no category, so the filter can count a job whose card shows no category at all",
  tag_disagrees_with_column:
    "the card and the filter name different categories for the same job, so two surfaces disagree about the same row",
};

export const TAG_PARITY_CHECKS = Object.keys(TAG_PARITY_READER_IMPACT);

function toCount(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Turns the function's rows into a verdict. A NULL count means the direction was not run on this pass and is reported
 * as not-run, never as zero: reading "not measured" as "clean" is the failure mode this whole check exists to avoid.
 */
export function compareTagParity(rows: TagParityRow[] | null | undefined): TagParityResult {
  const byName = new Map<string, number | null>();
  for (const row of rows ?? []) byName.set(row.check_name, toCount(row.mismatches));

  const failures: string[] = [];
  const notRun: string[] = [];
  for (const check of TAG_PARITY_CHECKS) {
    const count = byName.get(check);
    if (count === null || count === undefined) {
      notRun.push(check);
      continue;
    }
    if (count > 0) failures.push(`${check}: ${count} - ${TAG_PARITY_READER_IMPACT[check]}`);
  }
  return { ok: failures.length === 0, failures, notRun };
}
