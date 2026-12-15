/**
 * Run order for the description backfill when it is asked for `--source=all`.
 *
 * The 14 Dec 2026 run spent 22 of its 120 minutes on workable, ended on breezy, and never reached the six
 * detail sources behind them, so their rows have never been fetched. Detail mode runs first because that is
 * where the rows without a body are, and each group is ordered by the measured active backlog:
 * oracle 49,196 rows with no body, paylocity 21,703, bamboohr 21,630, careerplug 16,310, rippling,
 * successfactors; then the two list-mode sources, whose list payloads already carry most bodies.
 */
export const DETAIL_MODE_SOURCES = [
  'oracle',
  'paylocity',
  'bamboohr',
  'careerplug',
  'rippling',
  'successfactors',
] as const;

export const LIST_MODE_SOURCES = ['workable', 'breezy'] as const;

export const BACKFILL_SOURCE_ORDER: string[] = [...DETAIL_MODE_SOURCES, ...LIST_MODE_SOURCES];
