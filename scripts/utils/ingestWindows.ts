/**
 * The ingest's one reuse window, in hours, read from scripts/config/ingest-windows.json.
 *
 * Why this file exists (22 Dec 2026). Two rules ask the same question in two languages:
 *
 *   - the TypeScript side (loadKnownJobsForSource) decides whether a board's stored rows may be reused instead of
 *     refetching every detail, and it used to answer it from jobs.last_seen_at;
 *   - the Python side (scripts/scraper/engine.py) decides whether an unchanged row needs its last_seen_at stamped
 *     again, and it answers it from the row's stored last_seen_at.
 *
 * With board-seen on, last_seen_at stops moving for unchanged rows, so a TypeScript window written as a literal and a
 * Python window written as another literal would disagree within one run: the reader would reuse rows the writer had
 * just decided were fresh, or the writer would stamp rows the reader had just refetched. One number in one file is the
 * only version of this that cannot drift. scripts/scraper/ingest_windows.py reads the same file.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The shared file. scripts/config/, beside sources.json and the company configs. */
export const INGEST_WINDOWS_FILE = path.resolve(__dirname, '..', 'config', 'ingest-windows.json');

/** Used only when the file cannot be read or does not carry a usable number. The file is the source. */
export const DEFAULT_REUSE_WINDOW_HOURS = 24;

let cachedHours: number | null = null;

/**
 * The window in hours.
 *
 * A bad file is not fatal: the default is the value the file shipped with, so a parse failure degrades to today's
 * behaviour rather than stopping the ingest. It is still said out loud, because a silent fallback is how two windows
 * become two windows again.
 */
export function reuseWindowHours(): number {
  if (cachedHours !== null) return cachedHours;
  try {
    const raw = fs.readFileSync(INGEST_WINDOWS_FILE, 'utf8');
    const parsed = JSON.parse(raw) as { reuse_window_hours?: unknown };
    const value = Number(parsed?.reuse_window_hours);
    if (Number.isFinite(value) && value > 0) {
      cachedHours = value;
      return cachedHours;
    }
    console.warn(`   ⚠️ [Ingest Windows] ${INGEST_WINDOWS_FILE} has no usable reuse_window_hours; using ${DEFAULT_REUSE_WINDOW_HOURS}.`);
  } catch (err) {
    console.warn(`   ⚠️ [Ingest Windows] could not read ${INGEST_WINDOWS_FILE} (${(err as Error)?.message ?? err}); using ${DEFAULT_REUSE_WINDOW_HOURS}.`);
  }
  cachedHours = DEFAULT_REUSE_WINDOW_HOURS;
  return cachedHours;
}

/** The same window in milliseconds, for comparisons against Date.now(). */
export function reuseWindowMs(): number {
  return reuseWindowHours() * 60 * 60 * 1000;
}

/** Test seam: forget the cached read so a test can drive the file. */
export function resetReuseWindowCache(): void {
  cachedHours = null;
}
