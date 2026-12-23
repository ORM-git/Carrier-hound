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
  // SmartRecruiters belongs here: its own shard pass caps at 50 details per board per run, which is
  // why 30,289 active rows still hold the "<title> at <company>" stub and 2,764 hold nothing
  // (measured 20 Dec 2026). The shard keeps handling new postings; this drains the backlog.
  'smartrecruiters',
  // Softgarden writes bodies now, but its own detail pass is capped per board, so the 509 boards wired on 22 Dec
  // left their first pass body-less (1,993 rows). This is where those get filled.
  'softgarden',
] as const;

export const LIST_MODE_SOURCES = ['workable', 'breezy'] as const;

export const BACKFILL_SOURCE_ORDER: string[] = [...DETAIL_MODE_SOURCES, ...LIST_MODE_SOURCES];

const DAY_MS = 24 * 60 * 60 * 1000;
const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949;

/**
 * The same boards, starting somewhere else on every fire.
 *
 * A fire stops on its row limit or its clock long before it reaches the end of a source, and it always started at
 * the first board of the config file. The fires of 21 and 22 Dec 2026 both walked oracle's first 23 visited boards,
 * ACI Worldwide to Chubb, out of 432; the boards after them were never opened by either. The start is a function of
 * the clock, so nothing has to be stored: the time of day spreads the fires of one day across the list, and a
 * golden-ratio step moves every day's starts, so a drain that only fires once a day still reaches all of it.
 */
export function boardsForFire<T>(boards: readonly T[], nowMs: number): T[] {
  if (boards.length < 2) return [...boards];
  const day = Math.floor(nowMs / DAY_MS);
  const timeOfDay = (nowMs % DAY_MS) / DAY_MS;
  const start = Math.floor(((day * GOLDEN_RATIO_CONJUGATE + timeOfDay) % 1) * boards.length);
  return [...boards.slice(start), ...boards.slice(0, start)];
}
