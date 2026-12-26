/**
 * A resumable per-board cursor with a per-visit page budget (26 Dec 2026).
 *
 * Why: nine SuccessFactors tenants need 59-438 listing requests for one whole read (2,125 in all, about 35 minutes at
 * the one-request-per-second floor) against a fire of about 50 minutes carrying about 1,900 sources. More budget does
 * not fix that; a cursor makes a board's cost per visit independent of its size. A visit reads at most `pageBudget`
 * pages from where the last visit stopped, records where it stopped, and the next visit carries on. At the end of the
 * listing the cursor wraps to the top.
 *
 * The verdict discipline (the reason patch A exists): a visit that starts or stops mid-board is a slice, so the adapter
 * reports `cursor_partial` and sets ctx.partialListing. Neither closes nor miss counters move on it - closeAllowedByVerdict
 * wants complete, the miss counter wants complete or total_unknown, and the disappearance check skips a partial listing.
 * A board that fits in one visit (lupin, 59 requests) starts at 0, reaches the end and is judged exactly as today.
 *
 * Stitched passes: a pass read across several visits is judged here by stitchedPassVerdict - complete only when it
 * reached the end inside BOARD_CURSOR_PASS_WINDOW_MS and every resumed visit's boundary re-read matched (the previous
 * visit's last page showed the same ids in the same order, so no row slid past the cursor). That verdict is recorded on
 * the cursor row and is NOT fed to the close path. The disappearance check compares one visit's rows with the whole
 * board; feeding it a stitched verdict would need the pass's union of ids, which is not built. Until it is, a cursor
 * board closes nothing through ingest.
 *
 * What closes dead jobs on a cursor board, then: today only cleanup.ts rule 1 (a stated expires_at) and rule 3 (posted_at
 * past 45 days) - and the scheduled cleanup cron runs with --dry. A partial visit writes no job_board_seen row (its
 * listing is incomplete), so cleanup's fresh-board exemption does not shield these boards. OPEN, not built: either the
 * stitched pass's id union wired into the disappearance check, or a rate-limited detail-page check (one GET per unsighted
 * posting's own /job/ page, closing on a definite not-found).
 *
 * State lives in the mutable table board_read_cursor (supabase/migrations/20261226b_board_read_cursor.sql), one row per
 * board, never in the append-only job_fetch_evidence log.
 */
import type { CursorVisitPlan, CursorVisitReport } from "../../../scripts/adapters/types";

/** A pass stitched over longer than this is not one snapshot of the board, whatever its boundaries say. */
export const BOARD_CURSOR_PASS_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Pages per visit from INGEST_BOARD_CURSOR_PAGES: a positive whole number turns cursors on; anything else is off (null). */
export function cursorPagesFromEnv(raw: string | undefined | null): number | null {
  const t = String(raw ?? "").trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number.parseInt(t, 10);
  return n > 0 ? n : null;
}

export interface BoardCursorRow {
  source_type: string;
  board: string;
  /** Offset the next visit owns. 0 means the next visit starts a new pass at the top. */
  next_startrow: number;
  /** When the current pass's first visit started; null between passes. */
  pass_started_at: string | null;
  pass_visits: number;
  /** Every resumed visit of the current pass matched its boundary re-read. */
  pass_boundaries_ok: boolean;
  last_page_startrow: number | null;
  last_page_ids: string[] | null;
  /** The last finished pass's stitched verdict reason, and when it finished. Recorded, never read by the close path. */
  last_pass_verdict: string | null;
  last_pass_finished_at: string | null;
  updated_at: string;
}

export function planCursorVisit(row: BoardCursorRow | null, pageBudget: number): CursorVisitPlan {
  if (!row || row.next_startrow <= 0) return { startrow: 0, pageBudget, boundary: null };
  const boundary = row.last_page_startrow !== null && row.last_page_ids && row.last_page_ids.length > 0
    ? { startrow: row.last_page_startrow, ids: row.last_page_ids }
    : null;
  return { startrow: row.next_startrow, pageBudget, boundary };
}

export type StitchedReason = "stitched_whole" | "stitched_open" | "stitched_boundary_shift" | "stitched_stale";
export interface StitchedVerdict { complete: boolean; reason: StitchedReason }

export function stitchedPassVerdict(input: {
  passStartedAtMs: number;
  reachedEnd: boolean;
  boundariesOk: boolean;
  nowMs: number;
  windowMs?: number;
}): StitchedVerdict {
  if (!input.reachedEnd) return { complete: false, reason: "stitched_open" };
  if (!input.boundariesOk) return { complete: false, reason: "stitched_boundary_shift" };
  if (input.nowMs - input.passStartedAtMs > (input.windowMs ?? BOARD_CURSOR_PASS_WINDOW_MS)) return { complete: false, reason: "stitched_stale" };
  return { complete: true, reason: "stitched_whole" };
}

/**
 * The cursor row after one visit, and the stitched verdict when that visit ended a pass. A resumed visit proves its
 * stitch only with a matched boundary; a resumed visit with no boundary to re-read proves nothing, so the pass fails.
 */
export function nextCursorRow(
  prev: BoardCursorRow | null,
  key: { source_type: string; board: string },
  visit: CursorVisitReport,
  visitStartedAt: string,
  nowIso: string,
  windowMs: number = BOARD_CURSOR_PASS_WINDOW_MS
): { row: BoardCursorRow; passVerdict: StitchedVerdict | null } {
  const resumed = visit.startrow > 0;
  const passStartedAt = resumed && prev?.pass_started_at ? prev.pass_started_at : visitStartedAt;
  const stitchOk = resumed ? visit.boundaryMatched === true : visit.boundaryMatched !== false;
  const boundariesOk = (resumed ? (prev?.pass_boundaries_ok ?? false) : true) && stitchOk;
  const visits = (resumed ? (prev?.pass_visits ?? 0) : 0) + 1;
  if (visit.nextStartrow === null) {
    const passVerdict = visits === 1 && !resumed
      ? null // one whole read: judged by its own evidence, exactly as without a cursor
      : stitchedPassVerdict({ passStartedAtMs: Date.parse(passStartedAt), reachedEnd: true, boundariesOk, nowMs: Date.parse(nowIso), windowMs });
    return {
      row: {
        ...key, next_startrow: 0, pass_started_at: null, pass_visits: 0, pass_boundaries_ok: true,
        last_page_startrow: null, last_page_ids: null,
        last_pass_verdict: passVerdict ? passVerdict.reason : "one_visit",
        last_pass_finished_at: nowIso, updated_at: nowIso,
      },
      passVerdict,
    };
  }
  return {
    row: {
      ...key, next_startrow: visit.nextStartrow, pass_started_at: passStartedAt, pass_visits: visits, pass_boundaries_ok: boundariesOk,
      last_page_startrow: visit.lastPage ? visit.lastPage.startrow : null,
      last_page_ids: visit.lastPage ? visit.lastPage.ids : null,
      last_pass_verdict: prev?.last_pass_verdict ?? null,
      last_pass_finished_at: prev?.last_pass_finished_at ?? null,
      updated_at: nowIso,
    },
    passVerdict: null,
  };
}

/** The exact columns a cursor row carries, named so this read is not a `select("*")`.
 *  One line per column of BoardCursorRow; keep the two in step. */
const CURSOR_COLUMNS =
  "source_type,board,next_startrow,pass_started_at,pass_visits,pass_boundaries_ok,last_page_startrow,last_page_ids,last_pass_verdict,last_pass_finished_at,updated_at";

/** Minimal client surface, so the store is testable without Supabase. */
interface CursorClient { from(table: string): any }

let hasCursorTable: boolean | null = null;
export function __resetBoardCursorProbeForTests(): void { hasCursorTable = null; }

/**
 * The saved row (or null before the first visit). undefined when the table is missing or unreadable: the caller then
 * reads the board without a cursor, which is today's behaviour, never a guessed position.
 */
export async function loadBoardCursor(client: CursorClient, key: { source_type: string; board: string }): Promise<BoardCursorRow | null | undefined> {
  if (hasCursorTable === false) return undefined;
  try {
    const { data, error } = await client.from("board_read_cursor").select(CURSOR_COLUMNS).eq("source_type", key.source_type).eq("board", key.board).maybeSingle();
    if (error) { hasCursorTable = false; return undefined; }
    hasCursorTable = true;
    return (data as BoardCursorRow | null) ?? null;
  } catch {
    hasCursorTable = false;
    return undefined;
  }
}

export async function saveBoardCursor(client: CursorClient, row: BoardCursorRow): Promise<boolean> {
  try {
    const { error } = await client.from("board_read_cursor").upsert(row, { onConflict: "source_type,board" });
    return !error;
  } catch {
    return false;
  }
}
