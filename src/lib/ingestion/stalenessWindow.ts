/**
 * Per-source staleness windows for the unseen expiry rule (28 Dec 2026).
 *
 * WHAT THIS IS. A board's window is how long its rows may go unseen before absence from a complete read counts as
 * evidence that the board dropped them: a board read whole and often gets a short window, a board read rarely keeps
 * the long one. The window is a parameter and not a policy, because it governs only how long we trust an absence from
 * a read we can already prove was whole. `readAcceptance` decides WHETHER an absence is evidence; this decides FOR HOW
 * LONG.
 *
 * WHAT THIS IS NOT, and the next reader will propose it again. The condition it replaced was "a row must be absent
 * from every complete read inside its window, not merely from the latest one". It cannot be built from the evidence we
 * have, and building it would change no decision:
 *
 *   `jobs.last_seen_at` is written only by a read that listed the row (`touchUnchangedLastSeen` in scripts/ingest.ts,
 *   forward only, and it rides `expires_at` with it). So a row whose stamp is inside the window was listed by some
 *   read inside the window and is therefore NOT absent from every complete read in it; and a row whose stamp is
 *   outside the window is absent from EVERY read in it, complete or not. The two conditions select the identical set
 *   for any window length, so the every-read clause would protect nothing.
 *
 *   It would only mean something if we recorded WHICH jobs each read returned, and no live table does.
 *   `job_fetch_evidence.pages` is `{index, status, httpStatus, jobsReturned}` (src/lib/ingestion/fetchEvidence.ts),
 *   per-page counts and never identity. `job_board_seen` has 0 rows and is inert. `raw_source_snapshots`, which would
 *   hold the ids in the bytes, is NOT APPLIED (migration 20261130a) and its flag is off. Rejected on 28 Dec 2026 for
 *   that reason and not for cost: a per-read identity record would change a hot append path both lanes write, to buy a
 *   distinction that changes no outcome.
 *
 * WHAT THE FLAG IS. Off unless `CLEANUP_PER_SOURCE_WINDOW` is exactly 'true'. On, all four numbers must be present and
 * valid, and they come from the measured cadence distribution rather than from this file: a ceiling chosen for the
 * resource rather than for the work does not bound what it claims. Absent or invalid config, the pass logs why and
 * runs exactly as it does today.
 */
import { boardKey, sourceIdToBoardKey, type BoardRead } from "./readAcceptance";

/** The flag. Same reading as every other flag in this repo: on only when it says exactly 'true'. */
export const STALENESS_WINDOW_FLAG = "CLEANUP_PER_SOURCE_WINDOW";
export const HEALTHY_WINDOW_HOURS_VAR = "CLEANUP_HEALTHY_WINDOW_HOURS";
export const SLOW_WINDOW_HOURS_VAR = "CLEANUP_SLOW_WINDOW_HOURS";
export const HEALTHY_MIN_COMPLETE_READS_VAR = "CLEANUP_HEALTHY_MIN_COMPLETE_READS";
export const HEALTHY_MAX_MEAN_GAP_HOURS_VAR = "CLEANUP_HEALTHY_MAX_MEAN_GAP_HOURS";

export interface StalenessWindowConfig {
  /** Hours a row may go unseen on a board classified healthy before the unseen rule reaches it. */
  healthyHours: number;
  /** Hours for every other board. Never shorter than `healthyHours`. */
  slowHours: number;
  /** Complete reads inside the evidence window a board needs before it can be called healthy. */
  minCompleteReads: number;
  /** Mean gap, in hours, between a board's complete reads. Above this it is slow however many reads it has. */
  maxMeanGapHours: number;
}

export type StalenessBasis = "healthy" | "slow";

/** The window one row is judged against, and why it got that one. */
export interface StalenessWindow {
  hours: number;
  basis: StalenessBasis;
}

/**
 * A row's window, or null for a row that cannot be attributed to a board.
 *
 * Null is not "no window": the caller keeps the single `unseenExpiryDays` cutoff for those rows, which is today's
 * reach. That is the conservative direction, and it is why this returns null rather than the slow window: a row we
 * cannot place on a board should not be judged by a number that came from board health.
 */
export type StalenessWindowIndex = (job: { source_id?: string | null }) => StalenessWindow | null;

function positiveNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The config, and the reason there is none when there is none.
 *
 * `problem` is what a run logs. A flag that is on with an unusable number must not quietly do nothing, and it must not
 * quietly invent a number either: both are ways for a window to look shipped while nothing is judged by it.
 */
export function readStalenessWindowConfig(env: Record<string, string | undefined>): {
  config: StalenessWindowConfig | null;
  problem: string | null;
} {
  const on = (env[STALENESS_WINDOW_FLAG] ?? "").trim().toLowerCase() === "true";
  if (!on) return { config: null, problem: null };
  const healthyHours = positiveNumber(env[HEALTHY_WINDOW_HOURS_VAR]);
  const slowHours = positiveNumber(env[SLOW_WINDOW_HOURS_VAR]);
  const minCompleteReads = positiveNumber(env[HEALTHY_MIN_COMPLETE_READS_VAR]);
  const maxMeanGapHours = positiveNumber(env[HEALTHY_MAX_MEAN_GAP_HOURS_VAR]);
  const missing = [
    healthyHours === null ? HEALTHY_WINDOW_HOURS_VAR : null,
    slowHours === null ? SLOW_WINDOW_HOURS_VAR : null,
    minCompleteReads === null ? HEALTHY_MIN_COMPLETE_READS_VAR : null,
    maxMeanGapHours === null ? HEALTHY_MAX_MEAN_GAP_HOURS_VAR : null,
  ].filter((v): v is string => v !== null);
  if (missing.length > 0) {
    return { config: null, problem: `${STALENESS_WINDOW_FLAG} is on but ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing or not a positive number` };
  }
  const cfg = { healthyHours: healthyHours as number, slowHours: slowHours as number, minCompleteReads: minCompleteReads as number, maxMeanGapHours: maxMeanGapHours as number };
  if (cfg.healthyHours > cfg.slowHours) {
    return { config: null, problem: `healthy window (${cfg.healthyHours}h) is longer than the slow one (${cfg.slowHours}h), which would shorten nothing` };
  }
  return { config: cfg, problem: null };
}

/** What one board's read history says about it. */
export interface BoardReadStat {
  completeReads: number;
  /** Mean hours between consecutive complete reads, or null when the board has fewer than two. */
  meanGapHours: number | null;
}

/**
 * Per-board read statistics, from the evidence rows the pass already loaded.
 *
 * Only COMPLETE reads count. An interrupted or unproven read says nothing about how often the board is really visited,
 * and counting them would let a board that fails half its fetches look well covered.
 */
export function boardReadStats(reads: readonly BoardRead[]): Map<string, BoardReadStat> {
  const times = new Map<string, number[]>();
  for (const read of reads) {
    if (!read.complete) continue;
    const at = Date.parse(read.finishedAt);
    if (!Number.isFinite(at)) continue;
    const key = boardKey(read.source, read.board);
    const held = times.get(key);
    if (held) held.push(at);
    else times.set(key, [at]);
  }
  const out = new Map<string, BoardReadStat>();
  for (const [key, list] of times) {
    const sorted = [...list].sort((a, b) => a - b);
    const span = sorted[sorted.length - 1] - sorted[0];
    const gaps = sorted.length - 1;
    out.set(key, { completeReads: sorted.length, meanGapHours: gaps > 0 ? span / gaps / 3600000 : null });
  }
  return out;
}

export function isHealthyBoard(stat: BoardReadStat | undefined, config: StalenessWindowConfig): boolean {
  if (!stat) return false;
  if (stat.completeReads < config.minCompleteReads) return false;
  // A board with one complete read has no measured gap. It cannot be shown to be visited often, so it keeps the long
  // window: absence from a single read is the thinnest evidence there is.
  if (stat.meanGapHours === null) return stat.completeReads >= config.minCompleteReads && config.minCompleteReads <= 1;
  return stat.meanGapHours <= config.maxMeanGapHours;
}

/** The index `decideExpiry` consults, one lookup per row. */
export function buildStalenessWindows(
  reads: readonly BoardRead[],
  config: StalenessWindowConfig
): StalenessWindowIndex {
  const stats = boardReadStats(reads);
  return (job) => {
    const key = sourceIdToBoardKey(job.source_id);
    if (!key) return null;
    const stat = stats.get(key);
    return isHealthyBoard(stat, config)
      ? { hours: config.healthyHours, basis: "healthy" }
      : { hours: config.slowHours, basis: "slow" };
  };
}

/** The widest window a pass has to read evidence for, so a candidate is never missed by the query that selects it. */
export function widestWindowHours(config: StalenessWindowConfig | null, fallbackHours: number): number {
  if (!config) return fallbackHours;
  return Math.max(config.slowHours, fallbackHours);
}

/** `now - hours`, as an ISO instant. */
export function cutoffIso(nowIso: string, hours: number): string {
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) return nowIso;
  return new Date(now - hours * 3600000).toISOString();
}
