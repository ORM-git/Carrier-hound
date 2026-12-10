/**
 * Page-1 window (operator decision, taken 10 Dec 2026 to fix the page-1 timeout). This is a call made by the agent
 * operator running the fix, not by the site owner; do not attribute it to him.
 *
 * Page 1 of a filtered search is served from jobs posted inside this window, in date order, and the pages its keyset
 * cursor reaches keep following it by date. Deeper pages keep the cursor behaviour they had.
 *
 * Measured on country IN + category Logistics + sortBy=match (SQL agent, 10 Dec 2026):
 *  - full-set ranked page 1: 12.7s cold, 29.5s on a repeat, over a 15s statement timeout -> 503;
 *  - the same page bounded to 7 days, full 26-column select, date order: 390ms via an Index Scan on
 *    jobs_active_posted_at_id_idx that stops after 26 rows having removed about 1,255 by filter, ~1,300 buffers;
 *  - verified-first over the same bounded window: 11.9s, because the planner falls back to the salary bitmap;
 *  - the 6 hour, 24 hour, 7 day and 30 day windows returned the identical 26 ids in the identical order as the full set.
 *
 * So the window does not change what page 1 shows, and date order differs from the old verified-first page 1 by exactly
 * one row out of 26 (only 13 rows in the whole match set are unverified). That trade was accepted deliberately: 390ms
 * instead of 12.7 seconds.
 *
 * This is a window, not a smarter query. A salary-filtered page 1 still costs seconds when the window does not apply
 * (a sparse recent set falls back to the full-set page) and the cost of a full rank is unchanged.
 */
export const PAGE_ONE_WINDOW_DAYS = 7;

/** ISO timestamp for the page-1 window floor, `days` before `now`. */
export const pageOneWindowFloor = (now: number, days: number = PAGE_ONE_WINDOW_DAYS): string =>
  new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
