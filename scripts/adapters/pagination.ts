/**
 * How many pages one board may cost, and how a board that exceeds it is allowed to look.
 *
 * Three adapters paginated to a hard 50 pages of 100 and stopped as if the board had ended: 5,000
 * postings was the most any board could contribute, and the two largest stored boards on 14 Dec 2026
 * (lever TSMG 4,527, smartrecruiters AccorHotel 3,937) were close enough to that line for it to matter.
 *
 * Two rules replace the flat cap:
 *   1. When the provider states a total, the page count is derived from it, so a 12,000-posting board
 *      is read as 120 pages instead of being cut at 50.
 *   2. The ceiling stays absolute, because a provider's total is not something to trust with the
 *      process's runtime. At the ceiling the adapter emits an error page, so the fetch-evidence layer
 *      records page_error and never certifies a truncated board as complete.
 */
export const MAX_BOARD_PAGES = 200; // 20,000 postings at 100 a page
export const BOARD_PAGE_SIZE = 100;

/** Pages a board needs: its stated total divided by the page size, never more than the ceiling. */
export function boardPageCeiling(
  reportedTotal: number | null | undefined,
  pageSize: number = BOARD_PAGE_SIZE,
  ceiling: number = MAX_BOARD_PAGES
): number {
  if (reportedTotal != null && Number.isInteger(reportedTotal) && reportedTotal > 0 && pageSize > 0) {
    return Math.min(Math.ceil(reportedTotal / pageSize), ceiling);
  }
  return ceiling;
}

/**
 * The page an adapter records when the ceiling, not the board, ended the read. `error` rather than a
 * fourth status on purpose: evaluateBoardCompleteness already turns any non-ok page into
 * `page_error`, which is exactly the verdict a truncated board deserves.
 */
export function ceilingPageAttempt(index: number): {
  index: number;
  status: 'error';
  httpStatus: null;
  jobsReturned: number;
} {
  return { index, status: 'error', httpStatus: null, jobsReturned: 0 };
}
