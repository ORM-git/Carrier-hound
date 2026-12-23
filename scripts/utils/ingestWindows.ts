/**
 * The ingest's two windows, in hours, read from scripts/config/ingest-windows.json.
 *
 * They answer different questions, and until 23 Dec 2026 they shared one number. That is what the design review found:
 *
 *   - stampWindowHours (Python, scripts/scraper/engine.py): an unchanged row whose last_seen_at is inside this window
 *     is not stamped again. It has to stay well under the 7-day expiry clock, because a stamp that stops moving for
 *     longer than that is a live row cleanup may expire.
 *   - detailReuseWindowHours (TypeScript, loadKnownJobsForSource): a stored row inside this window may be reused
 *     instead of refetching its detail. It has to be longer than the time it takes to come round to a board again, or
 *     nothing is ever reused.
 *
 * At 24 hours the second was shorter than the 60-hour round, so a board's stored rows always looked stale: the four
 * runs on 22-23 Dec made 10,083 detail requests across 1,143 boards and reused none. Raising the one number would have
 * pushed the Python stamp toward the expiry, which is exactly what the shared value was protecting against, so the fix
 * is two values with one reader each.
 *
 * Both live in one file so neither language carries a literal of its own: a second copy is how two windows drift, and
 * the drift is silent - a detail fetched once more on every run, or a row reused after it changed.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The shared file. scripts/config/, beside sources.json and the company configs. */
export const INGEST_WINDOWS_FILE = path.resolve(__dirname, '..', 'config', 'ingest-windows.json');

/** Fallbacks, used only when the file cannot be read or does not carry a usable number. The file is the source. */
export const DEFAULT_STAMP_WINDOW_HOURS = 24;
export const DEFAULT_DETAIL_REUSE_WINDOW_HOURS = 132;
export const DEFAULT_OBSERVED_ROUND_HOURS = 60;

export interface IngestWindows {
  stampWindowHours: number;
  detailReuseWindowHours: number;
  observedRoundHours: number;
}

let cached: IngestWindows | null = null;

function positive(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Both windows, read once per process.
 *
 * A bad file is not fatal: each value falls back to the number the file shipped with, so a parse failure degrades to
 * the last known behaviour rather than stopping the ingest. It is still said out loud, because a silent fallback is
 * how two windows become two windows again.
 */
export function ingestWindows(): IngestWindows {
  if (cached) return cached;
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(fs.readFileSync(INGEST_WINDOWS_FILE, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    console.warn(
      `   ⚠️ [Ingest Windows] could not read ${INGEST_WINDOWS_FILE} (${(err as Error)?.message ?? err}); using the shipped defaults.`
    );
  }
  const stamp = positive(parsed.stamp_window_hours);
  const reuse = positive(parsed.detail_reuse_window_hours);
  const round = positive(parsed.observed_round_hours);
  if (!stamp) {
    console.warn(`   ⚠️ [Ingest Windows] ${INGEST_WINDOWS_FILE} has no usable stamp_window_hours; using ${DEFAULT_STAMP_WINDOW_HOURS}.`);
  }
  if (!reuse) {
    console.warn(`   ⚠️ [Ingest Windows] ${INGEST_WINDOWS_FILE} has no usable detail_reuse_window_hours; using ${DEFAULT_DETAIL_REUSE_WINDOW_HOURS}.`);
  }
  cached = {
    stampWindowHours: stamp ?? DEFAULT_STAMP_WINDOW_HOURS,
    detailReuseWindowHours: reuse ?? DEFAULT_DETAIL_REUSE_WINDOW_HOURS,
    observedRoundHours: round ?? DEFAULT_OBSERVED_ROUND_HOURS,
  };
  return cached;
}

/** The Python set-diff's skip, in hours. Read here for the invariant test; Python reads the same key itself. */
export function stampWindowHours(): number {
  return ingestWindows().stampWindowHours;
}

/** How long a stored detail may be reused, in hours. */
export function detailReuseWindowHours(): number {
  return ingestWindows().detailReuseWindowHours;
}

/** The same window in milliseconds, for comparisons against Date.now(). */
export function detailReuseWindowMs(): number {
  return detailReuseWindowHours() * 60 * 60 * 1000;
}

/** The measured time to come round to every board once, in hours. The invariant is stated against this. */
export function observedRoundHours(): number {
  return ingestWindows().observedRoundHours;
}

/**
 * Why the reuse window must clear the round: at or below it, a board's stored rows are always outside the window when
 * the board comes up again, so nothing is reused and every detail is fetched every round. One and a half rounds is the
 * floor the design review set; a board the run's deadline skips comes round again at about twice it, which is why the
 * shipped value sits above that.
 */
export const REUSE_WINDOW_ROUND_MULTIPLE = 1.5;

/** Test seam: forget the cached read so a test can drive the file. */
export function resetWindowCache(): void {
  cached = null;
}
