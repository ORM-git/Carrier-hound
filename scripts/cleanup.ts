import { SupabaseClient } from '@supabase/supabase-js';
import { deadlockRetryDelayMs, isDeadlockError } from '../src/lib/jobs/deadlock';
import { extractRunCoverage } from '../src/lib/observability/sourceHealth';
import { isEmployerAtsSourceType } from '../src/lib/jobs/atsSourceTypes';
import {
  buildReadAcceptance,
  toBoardRead,
  unseenExpiryAllowed,
  type BoardRead,
  type ReadAcceptanceIndex,
  type ReadVerdict,
} from '../src/lib/ingestion/readAcceptance';
import {
  BOARD_SEEN_FLAG,
  BOARD_SEEN_WINDOW_DAYS,
  boardSeenCutoffIso,
  boardSeenFlagOn,
  boardSeenWithinWindow,
  freshSighting,
  type BoardSeenIndex,
} from '../src/lib/ingestion/boardSeenWindow';

/**
 * Why a row counts as freshly sighted, in words a dry-run log can print.
 *
 * Two signals, and the log has to say which one did the work: a board read completely today and a stamp from last
 * week are different evidence, and a reader deciding whether an exemption is doing its job needs to see which fired.
 */
export function freshSightingWhy(
  job: { source_id?: string | null; last_seen_at?: string | null },
  ctx: { boardSeen?: BoardSeenIndex; unseenCutoff: string; boardSeenNow?: string }
): string {
  const nowIso = ctx.boardSeenNow ?? new Date().toISOString();
  if (boardSeenWithinWindow(job.source_id, ctx.boardSeen, nowIso)) {
    return `board ${job.source_id} read inside ${BOARD_SEEN_WINDOW_DAYS} days (last seen ${job.last_seen_at})`;
  }
  return `last seen ${job.last_seen_at} >= cutoff`;
}

/**
 * Boards read completely inside the window, for the sources in this pass's candidate set (24 Dec 2026).
 *
 * One read per pass, filtered to the source ids the candidates actually carry, so it costs a few hundred rows at
 * most. Null on any problem, and null means "no board liveness" - every exemption falls back to `last_seen_at`,
 * which is the pre-flag behaviour and is always safe. It is never read as "no board was read".
 */
export async function loadBoardSeenWindow(
  supabase: SupabaseClient,
  sourceIds: readonly (string | null | undefined)[],
  nowIso: string
): Promise<BoardSeenIndex | null> {
  const ids = Array.from(new Set(sourceIds.filter((id): id is string => !!id)));
  if (ids.length === 0) return new Map();
  try {
    const { data, error } = await supabase
      .from('job_board_seen')
      .select('source_id, seen_at')
      .in('source_id', ids)
      .gte('seen_at', boardSeenCutoffIso(nowIso));
    if (error) return null;
    const index = new Map<string, string>();
    for (const row of (data ?? []) as Array<{ source_id: string; seen_at: string }>) {
      if (row?.source_id && row?.seen_at) index.set(row.source_id, row.seen_at);
    }
    return index;
  } catch {
    return null;
  }
}

export interface UnseenCleanupSafetyCheckParams {
  isScheduled: boolean;
  isSeed: boolean;
  sourceFilter: string | null;
  capArgPresent: boolean;
  capValue: number;
  expectedShards?: number;
  runs?: readonly any[];
  cycleId?: string | null;
  /** How old the newest complete cycle may be, in hours. Defaults to SAFETY_CYCLE_MAX_AGE_HOURS. */
  maxCycleAgeHours?: number;
  /** Injectable clock, in ms, so a test can age a cycle without waiting. */
  nowMs?: number;
}

/**
 * Determines whether destructive unseen expiration cleanup is safe to perform.
 * Per reviewer rules: Only do global unseen cleanup for a complete scheduled corpus
 * run (all 6 shards, no source filter, no cap, scheduled mode). Otherwise skip unseen cleanup.
 */
/** How old the newest complete cycle may be before the check stops trusting it, in hours.
 *
 *  Measured, not guessed (23 Dec 2026): a cycle is one full shard rotation, and the scheduled layer runs one rotating
 *  shard per fire. The shard sequence over the last twenty fires is 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 10, 9, 8, 7,
 *  6, 5, 4 - descending, no repeats inside a rotation. Twelve fires at the cron's two-hour spacing is about 24 hours
 *  (shard 10 at 22 Dec 01:17Z and shard 10 again at 23 Dec 01:17Z are 24.0h apart), so the newest complete cycle is
 *  between zero and roughly a day old at any moment. A twelve-hour window would therefore block about half of all runs
 *  on a perfectly healthy pipeline - the off-switch-with-a-log-line this rule exists to avoid. 26h covers one rotation
 *  plus the slack of a missed fire; older than that is a pipeline that has genuinely stopped finishing rotations, and
 *  blocking there is the point. */
export const SAFETY_CYCLE_MAX_AGE_HOURS = 26;

/** One ingest cycle: the rows that share a cycle id, and the shard rows they carry. */
export interface SafetyCycle {
  cycleId: string;
  shards: Map<number, any>;
  /** Newest finished_at (else started_at) in the cycle, in ms, or null when no row carried a time. */
  finishedAt: number | null;
}

/** Group the runs the check was given into the cycles they belong to, newest cycle first.
 *
 *  Runs arrive newest-first (the caller reads them ordered by finished_at desc), so insertion order is cycle age order.
 *  A cycle id spans fires: `buildRunCoverage` keeps the previous fire's cycle id while the rotation still has shards
 *  the cycle has not covered (sourceHealth.ts records the same fact - eleven runs over 21 hours carrying one id), so a
 *  cycle is a rotation of twelve fires, not a single one. */
export function safetyCycles(runs: readonly any[] | null | undefined): SafetyCycle[] {
  const cycles = new Map<string, SafetyCycle>();
  for (const r of runs ?? []) {
    const cov = extractRunCoverage(r as never);
    const id = typeof cov?.cycle_id === "string" && cov.cycle_id.length > 0 ? cov.cycle_id : null;
    if (!id) continue;
    let cycle = cycles.get(id);
    if (!cycle) {
      cycle = { cycleId: id, shards: new Map(), finishedAt: null };
      cycles.set(id, cycle);
    }
    const shardIds = new Set<number>();
    if (typeof cov?.shard_id === "number" && Number.isSafeInteger(cov.shard_id)) shardIds.add(cov.shard_id);
    const covered = Array.isArray(cov?.covered_shards) ? cov!.covered_shards! : [];
    for (const shard of covered) {
      if (typeof shard === "number" && Number.isSafeInteger(shard)) shardIds.add(shard);
    }
    for (const shard of shardIds) {
      const existing = cycle.shards.get(shard);
      // A shard that succeeded answers for the shard, whatever a later re-run of it did.
      if (!existing || r.status === "success") cycle.shards.set(shard, r);
    }
    const stamp = Date.parse(String((r as any)?.finished_at || (r as any)?.started_at || ""));
    if (Number.isFinite(stamp) && (cycle.finishedAt === null || stamp > cycle.finishedAt)) cycle.finishedAt = stamp;
  }
  return [...cycles.values()];
}

/** Why a cycle does not count as complete, in the terms a person reading the log needs: which shards are missing and
 *  which reported something other than success. */
export function describeCycleGap(cycle: SafetyCycle, expectedShards: number): string {
  const missing: number[] = [];
  const notSuccessful: number[] = [];
  for (let shard = 0; shard < expectedShards; shard++) {
    const row = cycle.shards.get(shard);
    if (!row) missing.push(shard);
    else if (row.status !== "success") notSuccessful.push(shard);
  }
  const parts: string[] = [];
  if (missing.length > 0) parts.push(`missing shard(s): ${missing.join(", ")}`);
  if (notSuccessful.length > 0) parts.push(`shard(s): ${notSuccessful.join(", ")} not successful`);
  return parts.length > 0 ? parts.join("; ") : "all shards reported";
}

/** A cycle is complete when every expected shard reported, and every one of them succeeded. */
export function isCompleteCycle(cycle: SafetyCycle, expectedShards: number): boolean {
  for (let shard = 0; shard < expectedShards; shard++) {
    const row = cycle.shards.get(shard);
    if (!row || row.status !== "success") return false;
  }
  return true;
}

/** The newest cycle that reported every expected shard successfully, or null when no cycle in the runs is complete. */
export function newestCompleteCycle(
  runs: readonly any[] | null | undefined,
  expectedShards = 12
): SafetyCycle | null {
  return safetyCycles(runs).find((c) => isCompleteCycle(c, expectedShards)) ?? null;
}

/** The id of the newest complete cycle. The id-only form, for callers that do not need the age. */
export function safetyCycleId(
  runs: readonly any[] | null | undefined,
  expectedShards = 12
): string | null {
  return newestCompleteCycle(runs, expectedShards)?.cycleId ?? null;
}

export function shouldPerformUnseenCleanup(params: UnseenCleanupSafetyCheckParams): {
  allowed: boolean;
  reason: string;
} {
  // 1. Scheduled mode: must be scheduled, not seed
  if (params.isSeed) {
    return { allowed: false, reason: "Partial manual run: mode is 'seed' (not scheduled)." };
  }
  if (!params.isScheduled) {
    return { allowed: false, reason: "Partial manual run: mode is not 'scheduled'." };
  }

  // 2. No source filter
  if (params.sourceFilter) {
    return { allowed: false, reason: `Partial manual run: source filter active ('${params.sourceFilter}').` };
  }

  // 3. No cap: low cap (< 50000)
  if (params.capArgPresent && params.capValue < 50000) {
    return { allowed: false, reason: `Partial manual run: low job cap active (${params.capValue} < 50000).` };
  }

  // 4. The newest COMPLETE cycle, and only when it is recent enough to trust.
  //
  // A cycle is one rotation of shards across fires, so the newest cycle is nearly always mid-rotation and therefore
  // incomplete. Blocking on that is an off switch with a log line: the check would never pass. So the check judges the
  // newest cycle that did report every shard, and blocks only when there is no such cycle, or when the newest one is
  // older than the window - a pipeline that has stopped finishing rotations, not a cycle in flight.
  const expectedShards = params.expectedShards ?? 6;
  if (!params.runs || params.runs.length === 0) {
    return { allowed: false, reason: "Incomplete run: no ingest_runs recorded for cycle." };
  }

  const cycles = safetyCycles(params.runs);
  if (cycles.length === 0) {
    return { allowed: false, reason: "No cycle to judge: no ingest run carried a cycle id." };
  }

  // The caller's own cycle counts when it is complete (an ingest run judging the rotation it just closed), otherwise
  // the newest complete cycle the runs carry does. A cleanup-only run's synthetic id is never a complete cycle, which
  // is what made this check vacuous from the day it was written.
  const preferred = params.cycleId
    ? cycles.find((c) => c.cycleId === params.cycleId && isCompleteCycle(c, expectedShards))
    : undefined;
  const complete = preferred ?? cycles.find((c) => isCompleteCycle(c, expectedShards));

  if (!complete) {
    const newest = cycles[0];
    // Name the newest cycle's gap, and separately the newest cycle that had a shard report something other than
    // success: the newest cycle is usually just mid-rotation, and "missing 5..11" would hide a failed shard two
    // cycles back that a person needs to see.
    const failed = cycles.find((c) => [...c.shards.values()].some((row) => row.status !== "success"));
    const failedNote =
      failed && failed.cycleId !== newest.cycleId
        ? `; newest with a non-success shard ${failed.cycleId}: ${describeCycleGap(failed, expectedShards)}`
        : "";
    return {
      allowed: false,
      reason: `No complete cycle: none of the ${cycles.length} cycle(s) read reported all ${expectedShards} shards successfully (newest ${newest.cycleId}: ${describeCycleGap(newest, expectedShards)}${failedNote}).`,
    };
  }

  const maxAgeHours = params.maxCycleAgeHours ?? SAFETY_CYCLE_MAX_AGE_HOURS;
  const nowMs = params.nowMs ?? Date.now();
  const ageHours = complete.finishedAt === null ? null : (nowMs - complete.finishedAt) / 3_600_000;
  if (ageHours !== null && ageHours > maxAgeHours) {
    return {
      allowed: false,
      reason: `Stale complete cycle: newest complete cycle ${complete.cycleId} finished ${ageHours.toFixed(1)}h ago, past the ${maxAgeHours}h window.`,
    };
  }

  return {
    allowed: true,
    reason: `Complete scheduled corpus run verified: cycle ${complete.cycleId}, ${expectedShards}/${expectedShards} shards successful${ageHours === null ? "" : `, finished ${ageHours.toFixed(1)}h ago`}.`,
  };
}

/** Where the expiry read stopped: the (last_seen_at, id) of the last row it examined. */
export interface ExpiryCursor {
  lastSeenAt: string | null;
  id: string;
}

/**
 * The PostgREST filter that continues after one row of the (last_seen_at, id) order.
 *
 * No null branch, and that is the difference the 23 Dec reorder makes: the read sorts nulls FIRST, so a row with no
 * last_seen_at is at the head and is passed before any dated row. Once the cursor is on a dated row every null row is
 * behind it, and admitting `last_seen_at.is.null` here would put the whole null head back into every later page. The
 * null head is continued on id alone by readExpiryCandidates while the cursor is still null.
 */
export function expiryCursorFilter(cursor: ExpiryCursor): string {
  return `last_seen_at.gt.${cursor.lastSeenAt},and(last_seen_at.eq.${cursor.lastSeenAt},id.gt.${cursor.id})`;
}

export const EXPIRY_PAGE_SIZE = 1000;

const NO_ROWS_ANSWER = 'the expiry candidate read answered with no error and no rows array';

/**
 * Read the expiry candidates a page at a time, each page continuing after the last row the previous one examined.
 *
 * The read used to be one .limit(1000) with no cursor, and the open-board exemption preserves most of the candidate
 * set, so a run examined 1,000 rows, preserved almost all of them and expired a handful - and the same 1,000 came
 * back on the next run. Continuing past the last row makes the window move through the set whatever the exemption
 * decides about each row: a preserved row costs its own slot once, not every run.
 *
 * The order is (last_seen_at, id) ascending, nulls first, and it is what decides which rows a bounded read reaches at
 * all. Ordered by posted_at, the head was the oldest postings, and those are the live evergreen rows the board guard
 * preserves: 23 Dec measured 10,000 read and 61 expired, with 94,288 genuinely stale rows behind a head that never
 * cleared. Ordered by last_seen_at, the head is the least-recently-seen rows, which are the ones the guards do not
 * preserve, so a bounded run spends its budget on rows that can actually leave the set.
 *
 * The bound is in ROWS, not pages, and both paths pass the same one: MAX_EXPIRY_ROWS_PER_RUN, one run's budget. A
 * read that stops at the bound returns `truncated: true`; only a short page or an error means the set itself ended.
 *
 * last_seen_at can be null (a row can qualify through expires_at or posted_at alone). Nulls first means such a row is
 * at the head, never seen is the deadest state there is, and the head continues on id alone rather than on a
 * comparison that would never be true.
 */
export interface ExpiryDrain {
  rows: any[];
  error: any;
  pagesRead: number;
  reachedEnd: boolean;
  truncated: boolean;
}

/**
 * The walk has two phases, because a single nullable cursor cannot express the move from the never-seen rows to the
 * dated ones: `nulls` is last_seen_at IS NULL in id order, `dated` is the rest in (last_seen_at, id) order. A walk that
 * only carries a cursor pages to the end of the null head, gets a short page, and reads that as the end of the set.
 */
export type ExpiryPhase = 'nulls' | 'dated';

/** One page of candidates: a cursor (null at the start of a phase), a row count, and which phase to read. */
export type ExpiryPageReader = (
  cursor: ExpiryCursor | null,
  limit: number,
  phase: ExpiryPhase
) => Promise<{ data: any[] | null; error: any }>;

/**
 * Drain pages until the set ends or the run's bound is reached (28 Dec 2026).
 *
 * One loop for both reads. The PostgREST path and the job_expiry_candidates path page on the same key,
 * (last_seen_at, id), in the same order, so they must agree about what a page means: a short page ends the set, a full
 * page at the bound is a truncation, and a response equal to the request is NOT the end. That last one is the defect
 * behind the 23 Dec log line "reached the end of the set" over a corpus of 439,839.
 *
 * `resume` lets a caller make the first page itself, so it can tell "the function is not applied" from "the read
 * failed" before committing to a drain, and then hand the page it already has to this loop instead of asking twice.
 */
export async function drainExpiryPages(
  readPage: ExpiryPageReader,
  {
    pageSize = EXPIRY_PAGE_SIZE,
    maxRows,
    resume,
  }: {
    pageSize?: number;
    maxRows: number;
    /** A first page the caller already read, and the phase to continue in. A short page there means the caller has
     *  already advanced the phase, which is why `phase` is passed rather than inferred. */
    resume?: { rows?: any[]; pagesRead?: number; phase?: ExpiryPhase };
  }
): Promise<ExpiryDrain> {
  const rows: any[] = [...(resume?.rows ?? [])];
  let pagesRead = resume?.pagesRead ?? 0;
  let phase: ExpiryPhase = resume?.phase ?? 'nulls';
  let cursor: ExpiryCursor | null = null;
  if (rows.length > 0) {
    const last = rows[rows.length - 1];
    cursor = { lastSeenAt: last?.last_seen_at ?? null, id: String(last?.id ?? '') };
  }
  while (rows.length < maxRows) {
    const requested = Math.min(pageSize, maxRows - rows.length);
    const { data, error } = await readPage(cursor, requested, phase);
    // No error and no rows array is an answer nobody gave, not an empty set (row 327).
    if (error || !Array.isArray(data)) {
      return { rows, error: error ?? { message: NO_ROWS_ANSWER }, pagesRead, reachedEnd: false, truncated: false };
    }
    const page = data as any[];
    rows.push(...page);
    pagesRead += 1;
    if (page.length < requested) {
      // A short page ends a PHASE, not necessarily the set. The never-seen rows come first, so their end is where the
      // dated rows begin; a walk that stopped here would report a clean end over rows it never read (28 Dec 2026,
      // found by the job-write lane running both migrations). Only a short page in the dated phase ends the set.
      if (phase === 'nulls') {
        phase = 'dated';
        cursor = null;
        continue;
      }
      return { rows, error: null, pagesRead, reachedEnd: true, truncated: false };
    }
    const last = page[page.length - 1];
    cursor = { lastSeenAt: last?.last_seen_at ?? null, id: String(last?.id ?? '') };
  }
  // The loop can end because the set ended (handled above) or because the bound was reached. Only the second is a
  // truncation, and it has to be said out loud.
  return { rows, error: null, pagesRead, reachedEnd: false, truncated: true };
}

export async function readExpiryCandidates(
  buildPage: () => any,
  { pageSize = EXPIRY_PAGE_SIZE, maxRows }: { pageSize?: number; maxRows: number }
): Promise<ExpiryDrain> {
  return drainExpiryPages(
    async (cursor, requested, phase) => {
      let query = buildPage();
      if (phase === 'nulls') {
        // The never-seen rows, in id order. No cursor is the start of the phase.
        query = cursor ? query.is('last_seen_at', null).gt('id', cursor.id) : query.is('last_seen_at', null);
      } else {
        query = query.not('last_seen_at', 'is', null);
        // No dated cursor is the start of the dated phase, which is what a short null phase hands over.
        if (cursor?.lastSeenAt) query = query.or(expiryCursorFilter(cursor));
      }
      const { data, error } = await query.limit(requested);
      return { data: (data ?? null) as any[] | null, error };
    },
    { pageSize, maxRows }
  );
}

/**
 * The expiry candidate predicate: which active rows a cleanup run considers at all.
 *
 * One definition on purpose, and it is the fix for the defect behind the 19 Dec dry-run timeout. The dry run and the
 * live run each used to build this filter themselves, so a dry run could describe a candidate set the live run would
 * never read. Both paths call expiryCandidateQuery now, and the dry run's backlog total is countExpiryCandidates - the
 * same predicate, counted by the database instead of read page by page - so the two numbers cannot drift by
 * construction.
 *
 * `skipUnseenCheck` is part of the window rather than of the caller because it is part of the rule: a dispatched
 * cleanup has no ingest shards behind it, so its safety check sets it, and the candidate set then rests on expires_at
 * plus the 45-day rule. That is the shape this actually runs in, and it is why a dry run's total is comparable to a
 * real run's.
 */
export interface ExpiryWindow {
  nowIso: string;
  unseenCutoff: string;
  postedCutoff: string;
  usablePostedFloor: string;
  skipUnseenCheck: boolean;
}

/**
 * The OR filter the candidate set is built from.
 *
 * posted_at only counts inside the usable window. A placeholder date must not enter the candidate set at all, or it
 * comes back on every run: preserved forever for a live board job, or expired on a date that is not a date for a
 * direct source.
 */
export function expiryCandidateOrFilter(window: ExpiryWindow): string {
  const postedClause = `and(posted_at.lt.${window.postedCutoff},posted_at.gte.${window.usablePostedFloor})`;
  return window.skipUnseenCheck
    ? `expires_at.lt.${window.nowIso},${postedClause}`
    : `expires_at.lt.${window.nowIso},last_seen_at.lt.${window.unseenCutoff},${postedClause}`;
}

/** The candidate read, as a query: the live pass and the dry-run count both start here. */
export function expiryCandidateQuery(
  supabase: SupabaseClient,
  window: ExpiryWindow,
  columns: string,
  options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }
) {
  return supabase.from('jobs').select(columns, options).eq('is_active', true).or(expiryCandidateOrFilter(window));
}

/**
 * The backlog as a number, from the same predicate the read uses.
 *
 * PostgREST counts it in the database and returns no rows, so a dry run does not page through 300,000 candidates to
 * learn how many there are. That paging is what timed out at about 189,000 rows on 19 Dec 2026 and took the expiry
 * and purge stages down with it; the count answers the same question without reading the set.
 */
export async function countExpiryCandidates(
  supabase: SupabaseClient,
  window: ExpiryWindow
): Promise<{ count: number | null; error: any }> {
  const { count, error } = await expiryCandidateQuery(supabase, window, 'id', { count: 'exact', head: true });
  if (error) return { count: null, error };
  return { count: typeof count === 'number' ? count : null, error: null };
}

/**
 * The board-seen read (22 Dec 2026): cleanup's candidates come from public.job_expiry_candidates when that exists.
 *
 * The function is the same predicate as expiryCandidateQuery with one exclusion added: a row whose board was read
 * inside the last 7 days is not a candidate at all. That exclusion cannot live in the PostgREST filter - it is a
 * correlated NOT EXISTS against another table - which is why this is a function and not a wider `.or(...)`.
 *
 * The dry run reads through the same function, so its backlog number and the live run's candidate set cannot drift:
 * they are one call with one window.
 */
export function expiryReadPlan(hasBoardSeenTable: boolean, limit: number): { source: 'function' | 'query'; limit: number } {
  return hasBoardSeenTable ? { source: 'function', limit } : { source: 'query', limit };
}

/**
 * Whether an RPC failure means "this function has not been applied" rather than "the read broke".
 *
 * The distinction decides everything downstream: not-applied falls back to the query this file has always used, and
 * any other failure reports a failed stage and expires nothing. Reading a broken read as not-applied would expire on a
 * candidate set nobody actually read.
 */
export function isFunctionMissingError(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code ?? '');
  const message = String(error.message ?? '');
  // 42P01 is the table, not the function: the function body reads public.job_board_seen, so a database that has the
  // function but not the table fails the same way, and means the same thing - the new read is not available here.
  return (
    code === 'PGRST202' ||
    code === '42P01' ||
    /could not find the function|function .* does not exist|relation .*job_board_seen.* does not exist/i.test(message)
  );
}

/** Whether public.job_board_seen exists. False on any problem: false is the old path, which is always safe. */
export async function probeBoardSeenTable(supabase: SupabaseClient): Promise<boolean> {
  try {
    const { error } = await supabase.from('job_board_seen').select('source_id').limit(1);
    return !error;
  } catch {
    return false;
  }
}

/** The purge predicate: inactive or expired rows past the retention cutoff. One definition, as above. */
export const PURGE_CANDIDATE_OR = 'is_active.eq.false,status.eq.expired';

export function purgeCandidateQuery(
  supabase: SupabaseClient,
  deleteCutoff: string,
  columns: string,
  options?: { count?: 'exact' | 'planned' | 'estimated'; head?: boolean }
) {
  return supabase.from('jobs').select(columns, options).or(PURGE_CANDIDATE_OR).lt('last_seen_at', deleteCutoff);
}

/**
 * The two tables in which a reader holds a job: `saved_jobs` (their saved list) and `applications` (their tracker).
 *
 * Both point at `jobs(id)`, and the two foreign keys behave differently, which is why only one of them was noticed:
 * `saved_jobs.job_id` is ON DELETE CASCADE, so a purge destroys the entry and the reader's list silently loses a job
 * they chose; `applications.job_id` is ON DELETE SET NULL, so the application row survives but stops naming the job it
 * was made against - the tracker keeps a row the reader can no longer open. Neither is acceptable for a row a person
 * put there, so both are protected.
 */
const READER_HOLD_TABLES = ['saved_jobs', 'applications'] as const;

/** Rows per page when reading a reader-hold table. Small enough that a page is cheap, and paged rather than capped. */
const HOLD_PAGE_SIZE = 500;
/** A lookup that runs past this many rows is treated as failed, not as a complete answer. */
const HOLD_MAX_ROWS = 20_000;

/**
 * Whether a PostgREST row carries the string `id` the purge needs. The Supabase result type is a row-or-error union,
 * and the purge must not read a row it cannot identify: a non-string id is a row that cannot be matched against the
 * reader-hold tables, so the caller stops rather than guessing.
 */
function hasStringId(row: unknown): row is { id: string } {
  return typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).id === "string";
}

/**
 * Purge candidates minus the ones a reader holds.
 *
 * This path DELETES the row (`supabase.from('jobs').delete()` in the purge stage); it does not archive. That matters
 * here because the delete takes the cascade with it, so the guard has to be in what the run chooses to hand the
 * delete, not in the database.
 *
 * The lookup is paged, and a page that fills is never read as the end of the answer: PostgREST caps a response at
 * 1,000 rows, and a capped answer would read as "these rows are not held" for every row past the cap - the fail-open
 * shape this guard exists to prevent. Running past HOLD_MAX_ROWS is treated as a failed lookup for the same reason.
 *
 * A failed lookup stops the purge rather than letting it through: "we could not tell which rows are held" is not a
 * reason to delete the ones that are, and the cost of stopping is one run's purge, which the next run repeats.
 */
export async function excludeReaderHeldJobs(
  supabase: SupabaseClient,
  jobs: ReadonlyArray<{ id: string }>
): Promise<{ kept: Array<{ id: string }>; skipped: number; saved: number; applied: number; error: any }> {
  if (jobs.length === 0) return { kept: [], skipped: 0, saved: 0, applied: 0, error: null };
  const saved = new Set<string>();
  const applied = new Set<string>();
  const ids = jobs.map((j) => String(j.id));
  for (const table of READER_HOLD_TABLES) {
    const into = table === 'saved_jobs' ? saved : applied;
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      for (let from = 0; ; from += HOLD_PAGE_SIZE) {
        let data: unknown;
        let error: any;
        try {
          ({ data, error } = await supabase
            .from(table)
            .select('job_id')
            .in('job_id', chunk)
            .is('deleted_at', null)
            .order('job_id')
            .range(from, from + HOLD_PAGE_SIZE - 1));
        } catch (thrown: any) {
          // A thrown read is the same fact as a returned error: we do not know which rows are held.
          return { kept: [], skipped: 0, saved: 0, applied: 0, error: { message: thrown?.message || String(thrown) } };
        }
        if (error) return { kept: [], skipped: 0, saved: 0, applied: 0, error };
        const page = (data || []) as Array<{ job_id?: string | null }>;
        for (const row of page) if (row?.job_id) into.add(String(row.job_id));
        if (page.length < HOLD_PAGE_SIZE) break;
        if (from + HOLD_PAGE_SIZE >= HOLD_MAX_ROWS) {
          return {
            kept: [],
            skipped: 0,
            saved: 0,
            applied: 0,
            error: {
              message: `${table} lookup ran past ${HOLD_MAX_ROWS.toLocaleString()} rows; a capped answer is not a complete one, so the purge stops`,
            },
          };
        }
      }
    }
  }
  const held = (id: string) => saved.has(id) || applied.has(id);
  const kept = jobs.filter((j) => !held(String(j.id)));
  // Per-table hits, not a partition: a job can be both saved and applied, and it is counted in both. `skipped` is the
  // number of rows actually kept back, which is the number the delete must match.
  const savedHits = jobs.filter((j) => saved.has(String(j.id))).length;
  const appliedHits = jobs.filter((j) => applied.has(String(j.id))).length;
  return { kept, skipped: jobs.length - kept.length, saved: savedHits, applied: appliedHits, error: null };
}

/** The purge backlog as a number, from the same predicate the live purge reads with. */
export async function countPurgeCandidates(
  supabase: SupabaseClient,
  deleteCutoff: string
): Promise<{ count: number | null; error: any }> {
  const { count, error } = await purgeCandidateQuery(supabase, deleteCutoff, 'id', { count: 'exact', head: true });
  if (error) return { count: null, error };
  return { count: typeof count === 'number' ? count : null, error: null };
}

/** Which of the three expiry rules a reason string belongs to. */
// The bucket vocabulary lives in one module so cleanup, the ingest's own board sweep and the python lane cannot drift
// into three dialects of the same audit column (27 Dec 2026). Re-exported here because this file's callers and tests
// import it from here.
import { expiryReasonBucket, type ExpiryReasonBucket } from '../src/lib/jobs/expiryReason';
export { expiryReasonBucket };
export type { ExpiryReasonBucket } from '../src/lib/jobs/expiryReason';

/** One predicate the UPDATE re-asserts, so a row read as a candidate cannot be written once it no longer qualifies. */
export interface ExpiryUpdateGuardClause {
  column: 'last_seen_at' | 'posted_at' | 'expires_at';
  op: 'lt' | 'gte';
  value: string;
}

/**
 * The rule that expired a row, as predicates for the UPDATE's own WHERE (28 Dec 2026).
 *
 * The read and the write are two statements, and paging put up to ten page reads between them. Without this, a row read
 * on page one that a crawl re-sees before the write is expired on a last_seen_at it no longer carries - the same class
 * of bug as expiring a board job on a frozen stamp, which is why the read carries a board-seen shield in the first
 * place. Re-asserting the bucket's rule costs one predicate per chunk, because the loop already groups ids by bucket.
 *
 * The max-age bucket is the honest limit of this guard: re-seeing a row does not move posted_at, so the guard there is
 * a no-op for a re-see and that bucket still rests on the board-seen shield, as it does today.
 */
export function expiryUpdateGuard(reason: ExpiryReasonBucket, window: ExpiryWindow): ExpiryUpdateGuardClause[] {
  switch (reason) {
    case 'unseen':
      return [{ column: 'last_seen_at', op: 'lt', value: window.unseenCutoff }];
    case 'max-age':
      return [
        { column: 'posted_at', op: 'lt', value: window.postedCutoff },
        { column: 'posted_at', op: 'gte', value: window.usablePostedFloor },
      ];
    case 'expires_at':
    default:
      return [{ column: 'expires_at', op: 'lt', value: window.nowIso }];
  }
}

/** The chunk update with its bucket's rule in the WHERE. The caller adds `.select('id')` to count what it wrote. */
export function expiryUpdateQuery(
  supabase: SupabaseClient,
  chunk: string[],
  payload: Record<string, any>,
  reason: ExpiryReasonBucket,
  window: ExpiryWindow
) {
  let query: any = supabase.from('jobs').update(payload).in('id', chunk);
  for (const clause of expiryUpdateGuard(reason, window)) {
    query = query[clause.op](clause.column, clause.value);
  }
  return query;
}

/** Per-source, per-reason counts for a dry run: a table the owner can read instead of 11,073 lines. */
export function summariseExpiry(jobs: ReadonlyArray<{ source?: string | null; source_type?: string | null; expiration_reason?: string }>) {
  const bySource = new Map<string, { rows: number; unseen: number; maxAge: number; expiresAt: number }>();
  for (const job of jobs) {
    const key = job.source || job.source_type || 'unknown';
    const bucket = expiryReasonBucket(job.expiration_reason || '');
    const entry = bySource.get(key) || { rows: 0, unseen: 0, maxAge: 0, expiresAt: 0 };
    entry.rows += 1;
    if (bucket === 'unseen') entry.unseen += 1;
    else if (bucket === 'max-age') entry.maxAge += 1;
    else entry.expiresAt += 1;
    bySource.set(key, entry);
  }
  return Array.from(bySource.entries())
    .map(([source, counts]) => ({ source, ...counts }))
    .sort((a, b) => b.rows - a.rows || a.source.localeCompare(b.source));  // ties alphabetical, so the table is stable
}

/**
 * A posted_at older than this is not a posting date, so it decides nothing.
 *
 * Some adapters emit a placeholder instead of a date - Go's zero time (0001-01-01) from keka, a board's
 * default epoch from lever - and the row is then heartbeated for as long as the board lists it. On
 * 14 Dec 2026 production held 11,824 active rows whose posted_at was more than 1,000 days old, the
 * oldest 0001-01-01, every one of them seen within the last week.
 *
 * Such a date is not evidence of age, and trusting it did two things wrong. For a live board job it
 * kept the row in the max-age candidate set forever: the ATS exemption preserved it, so the rule
 * selected it on every run and never expired it. For a direct source it expired a job on the strength
 * of a date that is not a date. Outside this window the date is ignored and expires_at and
 * last_seen_at, which are ours and cannot be a placeholder, decide the row's fate.
 */
export const MAX_USABLE_POSTED_DAYS = 1825; // five years: longer than any live posting, far shorter than a placeholder

/** Rows one cleanup run reads, and therefore may expire. Ten pages of a thousand: enough to drain a backlog over a few
 *  runs, small enough that a run stays a run and not a migration. The dry run reads this same bound, because what it
 *  reports is what ONE run does; the rest of the backlog is a count (countExpiryCandidates), not rows. */
export const MAX_EXPIRY_ROWS_PER_RUN = 10_000;

/**
 * The most rows one PostgREST response can carry, whatever `p_limit` asks for.
 *
 * The project's PostgREST config sets `max_rows = 1000`, and it applies to setof-returning RPCs, so a function call
 * asking for 10,000 rows comes back with 1,000 and says nothing about the truncation. Measured on 23 Dec 2026: a
 * direct SQL call of `job_expiry_candidates(..., 2000)` returned 2,000 rows while the same call through the API
 * returned 1,000, and no `db_max_rows` or `pgrst.*` exists in pg_settings, pg_db_role_setstat or any role's
 * rolconfig - so nothing in the database can move it.
 *
 * It is a fact about the API, not about the candidate set, and the read must not treat it as evidence about the set:
 * while this is 1,000, MAX_EXPIRY_ROWS_PER_RUN is unreachable through PostgREST, and a response that comes back at
 * the cap is a response that was cut off, not a set that ended.
 */
export const API_MAX_ROWS_PER_RESPONSE = 1_000;

/** How many preserved rows a cleanup run names in its log. The count is the fact; a 9,000-line list buries it. */
export const PRESERVED_LIST_LIMIT = 20;

/**
 * How a dry run describes the order of the candidates it read.
 *
 * Only the fallback query path can say: there this file builds the ORDER BY itself. On the RPC path the function
 * chooses its own, and this client cannot see it, so the log says which function returned the rows and no more. It used
 * to name `(last_seen_at, id)` either way, and on 23 Dec that string was read as proof that a migration had been
 * applied when the body in the database could still have been the previous one. A log line is evidence about the run
 * that printed it, not about an object it cannot read.
 */
export function dryRunCandidateOrderPhrase(source: 'function' | 'query'): string {
  return source === 'query'
    ? 'in (last_seen_at, id) order'
    : 'in the order job_expiry_candidates returns (this client does not set it)';
}

/** Rows one live purge reads and deletes. Small on purpose: a purge is a per-run budget, not a migration. */
export const PURGE_ROWS_PER_RUN = 1_000;

/** Whether a posted_at is inside the usable window, i.e. is a date we can reason about at all. */
export function isUsablePostedAt(postedAt: string | null | undefined, floorIso: string): boolean {
  if (!postedAt) return false;
  const at = new Date(postedAt).getTime();
  const floor = new Date(floorIso).getTime();
  if (!Number.isFinite(at) || !Number.isFinite(floor)) return false;
  return at >= floor;
}

export interface CleanupConfig {
  unseenExpiryDays?: number; // default: 7 days
  maxPostedDays?: number; // default: 45 days
  maxUsablePostedDays?: number; // default: 1825 days; a posted_at older than this is ignored rather than aged
  permanentDeleteDays?: number; // default: 14 days
  dryRun?: boolean;
  skipUnseenCheck?: boolean; // destructive safety: skips last_seen_at expiration during seed/partial runs
}

/** A stage that did not do its job. Reported, not swallowed: a cleanup that half-ran used to exit 0. */
export interface CleanupFailure {
  stage: "select-expired" | "mark-inactive" | "select-purge" | "delete-purge" | "purge-proof" | "purge-held" | "count-backlog" | "count-purge";
  message: string;
}

export interface CleanupResult {
  markedExpired: number;
  /** Expiry chunks Postgres aborted as a deadlock loser (40P01) and the run sent once more. */
  deadlockRetried?: number;
  permanentlyDeleted: number;
  preservedBoardJobs?: number;
  /** Rows past the purge cutoff that a complete read did not clear: held back, not deleted. */
  purgeRowsShielded?: number;
  /** Rows past the purge cutoff that a reader holds in saved_jobs or applications: held back, not deleted. */
  purgeSkippedReaderHeld?: number;
  /** Every stage that failed. Empty means the run did all of its work. */
  failures: CleanupFailure[];
  /** True when a LIVE read stopped at its per-run bound, so the set it covered is one run's worth, not the corpus. */
  truncated?: boolean;
  /** The bound that was reached, when truncated. */
  truncationBound?: number;
  /**
   * How many pages the expiry candidate read asked for (26 Dec 2026).
   *
   * The number was measured on every run and then thrown away: `readExpiryCandidates` computes `pagesRead` and the run
   * only used it in a log line, so no cell anywhere could assert that the read stopped when the set did. A fixture
   * cannot supply the number either - the fakes serve their expiry rows on one call and their purge rows on the next,
   * on the same chain, so a runaway expiry loop is handed the purge rows and looks like an ordinary second stage.
   * Carried here, beside the truncation facts it belongs with, so the count comes from the function that pages.
   */
  expiryPagesRead?: number;
  /** True when that read reached the end of the set rather than stopping at the run's bound. */
  expiryReachedEnd?: boolean;
  /** Dry run only: how many active rows match the expiry rules right now, counted by the database. Null when the
   *  count failed or was not run. This is a candidate total, not an expiry total. */
  backlogCandidates?: number | null;
  /** Dry run only: how many rows are past the purge cutoff right now, counted by the database. */
  purgeBacklogCandidates?: number | null;
  /** Dry run only: the ids one run would act on, in the order a run would act on them, and how many candidates that
   *  run reads. This is the set a live run expires over the same corpus; the acceptance test pins them equal. */
  dryRunFirstPass?: { candidates: number; expireIds: string[] };
  /**
   * Which read produced the candidate set (22 Dec 2026): 'function' is public.job_expiry_candidates, which excludes
   * boards read in the last 7 days; 'query' is the PostgREST predicate this file used before that function existed.
   *
   * It is on the result because a green dry run that took the old path proves nothing about the new one, and the only
   * way to tell the two apart from the outside is for the run to say which one it took.
   */
  expiryReadSource?: 'function' | 'query';
}

/**
 * Determines whether a job originates from an official employer ATS board.
 *
 * The type list lives in src/lib/jobs/atsSourceTypes.ts so cleanup, ingest and source priority
 * agree on what an employer board is. Legacy rows carry a "-board" suffix ('greenhouse-board').
 */
/**
 * What the expiry pass should do with one candidate row.
 *
 * Extracted from the loop so the decision can be tested directly, because the decision is what went wrong: the
 * open-board protection was written as `!skipUnseenCheck && last_seen_at >= unseenCutoff`, tying a corpus-safety
 * rule to the switch that disables the UNSEEN rule. A `workflow_dispatch` cleanup has no ingest shards behind it,
 * so its safety check sets skipUnseenCheck and board protection went off with it - the 18 Dec dry run reported it
 * would expire 322,286 rows past the 45-day rule, of which ~252,730 were jobs a board still listed.
 *
 * A row a board still lists is not dead, whatever else is or is not running. That is now its own condition.
 */
export interface ExpiryDecision {
  expire: boolean;
  reason: string;
  preserved: boolean;
}

export function decideExpiry(
  job: { id?: string; source?: string; source_id?: string | null; source_type?: string; expires_at?: string | null; last_seen_at?: string | null; posted_at?: string | null },
  ctx: {
    nowIso: string;
    unseenCutoff: string;
    postedCutoff: string;
    usablePostedFloor: string;
    skipUnseenCheck: boolean;
    unseenExpiryDays: number;
    maxPostedDays: number;
    isUsablePostedAt: (postedAt: string, floor: string) => boolean;
    /**
     * Boards read completely inside the window, keyed by source_id (24 Dec). Absent means no board liveness was
     * loaded - the flag is off, the table is missing, or the read failed - and every exemption falls back to the
     * stamp, which is exactly the pre-flag behaviour.
     */
    boardSeen?: BoardSeenIndex;
    /** The instant board liveness is judged against. Defaults to the row's own pass when absent. */
    boardSeenNow?: string;
    /**
     * Whether this row's board was read completely. Absent means the pass holds NO read evidence - a failed or skipped
     * evidence read - and that is now the shielding case, not the permissive one: a date alone never expires a row
     * (23 Dec). A caller that can look at fetch evidence supplies it.
     */
    readAcceptance?: ReadAcceptanceIndex;
  }
): ExpiryDecision {
  const keep = { expire: false, reason: "", preserved: false };
  // An open board job seen inside the window is alive, whichever date field says otherwise. Set here rather than
  // returned, so the rules below still get their say: a job that is ALSO unseen or past max age is judged by them.
  let preservedByBoard = false;
  // A row shielded by the read verdict on one rule is not thereby exempt from the others: it falls through to the
  // rules below, which judge its dates instead of its absence. Set here, above rule 1, because rule 1 shields too.
  let shieldedByRead: string | null = null;
  // 1. Explicit expiration timestamp passed
  if (job.expires_at && job.expires_at < ctx.nowIso) {
    // A date is not proof of death, and until 23 Dec this branch acted on the date alone: `expires_at` is written as
    // "last fetch + 7 days" (src/lib/ingest/jobExpiry.ts:24), so on a board the crawl revisits every three weeks it
    // passes while the board still lists the job, and cleanup's daily cron expired live rows. The read-acceptance
    // verdict governed only the unseen rule. It governs this one too now, with the same meaning: only a read strong
    // enough to act on lets a date expire a row, and no evidence at all is `unread`, which shields.
    const expiryVerdict: ReadVerdict = ctx.readAcceptance ? ctx.readAcceptance(job) : "unread";
    if (!unseenExpiryAllowed(expiryVerdict)) {
      // 24 Dec: this used to return here, and that made an unproven read an exemption from every rule below rather
      // than a shield on this one. A row past `expires_at` on a board nobody could read kept its 45-day maximum
      // unjudged, so the one date rule that IS retention policy never ran on exactly the rows most likely to need it -
      // a board that stopped being read keeps its rows forever. Set the shield and fall through, the way rule 2 does.
      shieldedByRead = `expires_at (${job.expires_at}) < now, but the source read is not accepted (${expiryVerdict}): a date is not proof without a complete recent read of the board`;
    } else if (freshSighting(job, ctx)) {
      // The same exemption rule 3 carries, for the same reason. `expires_at` is not proof of death: on 18 Dec 2026,
      // 4,490 of the 4,535 active rows past it had been seen on their board inside seven days (3,427 inside one day),
      // and five of five sampled were postings the board was still listing. Expiring them would have deactivated live
      // openings to close a handful that were genuinely finished. A job the board has dropped stops updating
      // last_seen_at, so it becomes eligible here once the window passes - the exemption delays that, it does not
      // prevent it.
      //
      // 27 Dec 2026: this branch used to require `isAtsJob(job)` as well, so a feed or aggregator row past its
      // `expires_at` fell straight to the expire below however recently its board had listed it. Measured that day:
      // 365,037 active rows carry an `expires_at` in 29-31 Dec, 357,879 of them are shielded by a board read inside
      // the window, and 4,069 were due to close - every one of them non-ATS, and every one closed by this branch and
      // not by a missing shield. Being seen is the evidence; whether the source is an ATS board is not. The shield
      // rule, the read-acceptance verdict and the age rules are unchanged, and rule 3 still judges a row past the
      // 45-day maximum on its own terms.
      preservedByBoard = true;
    } else {
      return { expire: true, reason: `expires_at (${job.expires_at}) < now`, preserved: false };
    }
  }
  // 2. Unseen for unseenExpiryDays (vanished from source / board).
  //    Absence from a read is evidence of a dropped job only when the read was complete. A read that timed out, lost
  //    a page, was capped, or did not run at all proves nothing about the board, and the per-source time budget makes
  //    those reads routine, so the verdict gates the rule here rather than annotating the log afterwards. A shielded
  //    row is NOT expired on the unseen rule, and it falls through to the age rules below, which judge its dates
  //    instead of its absence - so an unreadable board still drains at the posted_at maximum rather than living
  //    forever.
  if (!ctx.skipUnseenCheck && job.last_seen_at && job.last_seen_at < ctx.unseenCutoff) {
    const verdict: ReadVerdict = ctx.readAcceptance ? ctx.readAcceptance(job) : 'unread';
    // 24 Dec: a stale STAMP is not the same as an absent job. With board-seen on, a board read completely today
    // leaves its rows' last_seen_at frozen, so this rule would expire live jobs on a stamp the flag stopped moving.
    // A fresh sighting - board liveness first, the stamp second - means the absence proves nothing here.
    if (unseenExpiryAllowed(verdict) && !freshSighting(job, ctx)) {
      return { expire: true, reason: `last_seen_at (${job.last_seen_at}) < ${ctx.unseenCutoff} (${ctx.unseenExpiryDays}d unseen)`, preserved: false };
    }
    const unseenShield = `source read not accepted (${verdict}): a timed-out or partial read is not a miss (last seen ${job.last_seen_at})`;
    // Both rules can shield the same row. Keep both reasons: a dry-run log that shows only the last one hides which
    // rule the row survived.
    shieldedByRead = shieldedByRead ? `${shieldedByRead}; ${unseenShield}` : unseenShield;
  }
  // 3. posted_at older than maxPostedDays, and inside the usable window
  if (job.posted_at && job.posted_at < ctx.postedCutoff && ctx.isUsablePostedAt(job.posted_at, ctx.usablePostedFloor)) {
    // Open ATS board job protection: a job seen recently on the employer's board is an active opening the employer
    // chose to keep live. NOT gated on skipUnseenCheck - that gate is what let a dispatched run expire live jobs.
    // 24 Dec: reads board liveness first and the stamp second (freshSighting), because last_seen_at is exactly the
    // column the board-seen flag freezes - an exemption written against it is an exemption the flag disables.
    if (isAtsJob(job) && freshSighting(job, ctx)) {
      return { expire: false, reason: `Active open board job (${freshSightingWhy(job, ctx)}; employer still listing role)`, preserved: true };
    }
    return { expire: true, reason: `posted_at (${job.posted_at}) < ${ctx.postedCutoff} (${ctx.maxPostedDays}d max age)`, preserved: false };
  }
  if (preservedByBoard) {
    return {
      expire: false,
      reason: `Active open board job (expires_at ${job.expires_at} passed, but ${freshSightingWhy(job, ctx)}; employer still listing role)`,
      preserved: true,
    };
  }
  if (shieldedByRead) {
    return { expire: false, reason: shieldedByRead, preserved: true };
  }
  return keep;
}

export function isAtsJob(job: { source?: string; source_type?: string }): boolean {
  if (job.source_type === 'ats') return true;
  if (!job.source) return false;
  const s = job.source.toLowerCase();
  if (isEmployerAtsSourceType(s)) return true;
  if (s.endsWith('-board')) return isEmployerAtsSourceType(s.slice(0, -6));
  return false;
}

/**
 * Runs cleanup rules:
 * 1. Mark jobs inactive/expired if expires_at < now OR last_seen_at < 7d ago OR posted_at < 45d ago,
 *    where posted_at only counts when it is inside the usable window (see MAX_USABLE_POSTED_DAYS).
 *    Special rule for ATS board jobs: Open board jobs that are still actively listed on the employer's
 *    board (last_seen_at >= unseenCutoff) are preserved and NOT wrongly expired by the 45-day rule.
 * 2. Permanently delete inactive jobs where last_seen_at < 14d ago.
 */
/**
 * The run's exit code. A failure in any stage is a failed run, even when another stage succeeded: a cleanup that
 * expired nothing because its read timed out and still purged a batch has not done its job, and reporting that as
 * success is the exact shape of the 196,000-row run that timed out and went green.
 */
export function cleanupExitCode(result: Pick<CleanupResult, "failures">): number {
  return result.failures.length > 0 ? 1 : 0;
}

/**
 * The purge asks the unseen rule's question in the harsher tense: not "may this row go inactive" but "may it be
 * deleted". Until 23 Dec the purge deleted on a date alone - `last_seen_at` older than `permanentDeleteDays` - which
 * on a board the crawl revisits every three weeks deletes jobs that board still lists, and a delete has no undo.
 *
 * So the same proof the unseen rule demands is demanded here: a complete read of the row's board inside the window
 * that did not list it. A pass holding no evidence at all (a failed evidence read) purges nothing.
 *
 * "unattributed" (no source_id to attribute) is allowed, matching the unseen rule: legacy rows would otherwise never
 * purge. That is the one asymmetry, and it is why the purge select now carries `source_id`.
 */
export function purgeIdsToDelete(
  jobs: readonly { id: string; source_id?: string | null }[],
  readAcceptance: ReadAcceptanceIndex | undefined
): { ids: string[]; shielded: number; verdicts: Partial<Record<ReadVerdict, number>> } {
  const ids: string[] = [];
  const verdicts: Partial<Record<ReadVerdict, number>> = {};
  for (const job of jobs) {
    const verdict: ReadVerdict = readAcceptance ? readAcceptance(job) : 'unread';
    verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
    if (unseenExpiryAllowed(verdict)) ids.push(job.id);
  }
  return { ids, shielded: jobs.length - ids.length, verdicts };
}

/**
 * The fetch-evidence rows for the boards in one expiry pass.
 *
 * Returns null when the evidence cannot be read at all, so the caller can tell "no board was read" from "I could not
 * find out": the first shields every row, the second must not silently become that. Rows are selected for the whole
 * family rather than for the candidate boards, because the evidence table keys a board as (source, board) and the job
 * row only carries the two joined into `source_id`.
 */
export async function loadBoardReads(
  supabase: SupabaseClient,
  jobs: readonly { source_id?: string | null }[],
  unseenCutoff: string
): Promise<BoardRead[] | null> {
  const families = Array.from(
    new Set(
      jobs
        .map((job) => String(job.source_id ?? '').split(/[:\-]/)[0].trim().toLowerCase())
        .filter((family) => family.length > 0)
    )
  );
  if (families.length === 0) return [];
  // Paged newest-first. The table holds one row per FETCH, so a week of one busy family is tens of thousands of rows
  // and a one-shot select would silently stop at the server's page cap and read every board past it as unread.
  // Newest-first also means that if the cap is reached, the reads kept are the ones that decide a verdict today.
  const reads: BoardRead[] = [];
  const PAGE = 1000;
  const MAX_ROWS = 50000;
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await supabase
      .from('job_fetch_evidence')
      .select('source, board, complete, completeness_reason, finished_at')
      .gte('finished_at', unseenCutoff)
      .in('source', families)
      .order('finished_at', { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) {
      console.warn(`   ⚠️ [Cleanup] Fetch evidence read failed: ${error.message}`);
      return null;
    }
    const page = (data ?? []) as Record<string, unknown>[];
    for (const row of page) {
      const read = toBoardRead(row);
      if (read) reads.push(read);
    }
    if (page.length < PAGE) return reads;
  }
  console.warn(`   ⚠️ [Cleanup] Fetch evidence read stopped at ${MAX_ROWS.toLocaleString()} rows; boards beyond it read as unread and are shielded.`);
  return reads;
}

export async function runJobCleanup(
  supabase: SupabaseClient,
  config: CleanupConfig = {}
): Promise<CleanupResult> {
  const {
    unseenExpiryDays = 7,
    maxPostedDays = 45,
    maxUsablePostedDays = MAX_USABLE_POSTED_DAYS,
    permanentDeleteDays = 14,
    dryRun = false,
    skipUnseenCheck = false,
  } = config;

  const failures: CleanupFailure[] = [];
  const now = new Date();
  const unseenCutoff = new Date(now.getTime() - unseenExpiryDays * 24 * 60 * 60 * 1000).toISOString();
  const postedCutoff = new Date(now.getTime() - maxPostedDays * 24 * 60 * 60 * 1000).toISOString();
  const usablePostedFloor = new Date(now.getTime() - maxUsablePostedDays * 24 * 60 * 60 * 1000).toISOString();
  const deleteCutoff = new Date(now.getTime() - permanentDeleteDays * 24 * 60 * 60 * 1000).toISOString();
  const nowIso = now.toISOString();

  console.log(`\n🧹 [Cleanup] Running expiration & retention checks...`);
  if (skipUnseenCheck) {
    console.log(`   - Unseen cutoff: SKIPPED (destructive safety active: partial/seed/incomplete run)`);
  } else {
    console.log(`   - Unseen cutoff: ${unseenCutoff} (${unseenExpiryDays} days)`);
  }
  console.log(`   - Max age cutoff: ${postedCutoff} (${maxPostedDays} days)`);
  console.log(`   - Usable posted_at floor: ${usablePostedFloor} (${maxUsablePostedDays} days; older dates are ignored, not aged)`);
  console.log(`   - Permanent purge cutoff: ${deleteCutoff} (${permanentDeleteDays} days)`);

  let markedExpired = 0;
  /** Rows the write guard held back: read as candidates, but no longer matching the rule at write time. */
  let expiryGuardHeld = 0;
  let deadlockRetried = 0;
  let permanentlyDeleted = 0;
  /** Rows past the purge cutoff held back because their board's last read was not complete. */
  let purgeRowsShielded = 0;
  /** Rows past the purge cutoff held back because a reader holds them in saved_jobs or applications. */
  let purgeSkippedReaderHeld = 0;

  // Find active jobs that meet expiration criteria
  let expiredJobs: any[] | null = null;
  let selectExpiredError: any = null;

  // The window the rules are evaluated against, and the one predicate both paths read from: the live pass and the
  // dry run's backlog count call expiryCandidateQuery, so a dry run cannot describe a set a real run would not read.
  const window: ExpiryWindow = { nowIso, unseenCutoff, postedCutoff, usablePostedFloor, skipUnseenCheck };

  // One order for both paths: (last_seen_at, id) ascending, nulls first. It is a position in a total order rather
  // than an offset into a result set the update keeps changing, and it is also which rows a bounded read reaches:
  // the least-recently-seen rows come first, and those are the ones the guards do not preserve. The old order put the
  // oldest POSTINGS first, which is where the live evergreen board rows live, so every run re-read a head that could
  // not clear. See the 23 Dec measurement in docs/job-write-rollout.md.
  //
  // The function's own ORDER BY must match this exactly, or the two paths read one set in two orders: that is
  // 20261223d_job_expiry_candidates_order_by_last_seen.sql.
  //
  // Both paths read the SAME number of rows: one run's budget. The dry run used to read up to 500,000 candidates to
  // describe the whole backlog, and the deep pages were slow enough that one of them hit the database's two-minute
  // statement timeout at about row 189,000, taking the expiry and purge stages down with it. A dry run has no use for
  // the rows past the first pass: it acts on none of them. The backlog is a count now (countExpiryCandidates).
  const expirySelect = () =>
    expiryCandidateQuery(
      supabase,
      window,
      'id, title, company, source, source_id, source_type, last_seen_at, posted_at, expires_at'
    )
      .order('last_seen_at', { ascending: true, nullsFirst: true })
      .order('id', { ascending: true });
  const expiryBound = MAX_EXPIRY_ROWS_PER_RUN;
  // 22 Dec 2026: read through the function when the board-seen table exists, so a board read in the last 7 days keeps
  // its jobs out of the candidate set. Everything else about this read is unchanged.
  // No separate probe of job_board_seen: the function is the probe. Calling it costs one statement per run, and a
  // database without the table answers 42P01 from inside it, which is the same "not applied" the function's own
  // absence answers with. That also keeps this read out of a client's fixture: a positional fake sees one statement,
  // the one that matters, instead of one for a probe and one for the read.
  const canCallFunction = typeof (supabase as { rpc?: unknown }).rpc === 'function';
  if (!canCallFunction) {
    console.warn('   \u26a0\ufe0f [Cleanup] this client has no rpc; reading expiry candidates with the existing query.');
  }
  // 24 Dec 2026: with board-seen on, the candidate read MUST be the shielded one. The fallback query has no board-seen
  // clause - it cannot, that is a correlated NOT EXISTS - and with the flag on the rows it returns carry a frozen
  // `last_seen_at`, so rule 2 would expire live jobs on a stamp the crawl stopped moving. A candidate set nobody
  // shielded is the same class of thing as a candidate set nobody read: not evidence about any job. So the run expires
  // nothing and fails loudly instead of falling through to the old query.
  const boardSeenOn = boardSeenFlagOn(process.env[BOARD_SEEN_FLAG]);
  // One exit for both fallback branches, so "refused to read unshielded" cannot be spelled two different ways.
  const refuseUnshielded = (message: string): CleanupResult => {
    console.error(`\u274c [Cleanup] ${message}`);
    failures.push({ stage: 'select-expired', message });
    return {
      markedExpired: 0,
      permanentlyDeleted: 0,
      preservedBoardJobs: 0,
      purgeRowsShielded: 0,
      failures,
      expiryReadSource: 'query',
    };
  };
  if (boardSeenOn && !canCallFunction) {
    return refuseUnshielded(
      `${BOARD_SEEN_FLAG} is on but this client cannot call job_expiry_candidates, so the board-seen shield cannot be ` +
        `applied to the candidate read. Expiring nothing this pass rather than reading unshielded candidates.`
    );
  }
  const plan = expiryReadPlan(canCallFunction, expiryBound);
  // 28 Dec 2026: the function path pages, so the API's per-response cap no longer sets the run's ceiling. A page is
  // still capped at API_MAX_ROWS_PER_RESPONSE rows; the drain asks for that many and continues from the cursor, so a
  // run reaches MAX_EXPIRY_ROWS_PER_RUN. Before this the ceiling was min(10,000, 1,000): the preferred read had a
  // tenth of the throughput of the path it replaced, and a run could only ever act on the first 1,000 candidates.
  const readCeiling = expiryBound;
  let expiryReadSource: 'function' | 'query' = plan.source;
  let expiryDrain: Awaited<ReturnType<typeof readExpiryCandidates>>;
  let res: { data: any[]; error: any };
  let functionReadFailed = false;
  if (plan.source === 'function') {
    // 28 Dec 2026: the function pages. One page at a time, on the same (last_seen_at, id) cursor the query path uses,
    // because the API returns at most API_MAX_ROWS_PER_RESPONSE rows per response and the function took a limit but no
    // cursor - so a run could only ever act on the first 1,000 candidates. The first page is made here rather than
    // inside the drain, so "the function is not applied" can be told apart from "the read failed" before paging starts.
    const readFunctionPage: ExpiryPageReader = async (cursor, limit, phase) => {
      const rpc = await supabase.rpc('job_expiry_candidates', {
        p_now: nowIso,
        p_unseen_cutoff: unseenCutoff,
        p_posted_cutoff: postedCutoff,
        p_usable_floor: usablePostedFloor,
        p_skip_unseen: skipUnseenCheck,
        p_limit: limit,
        // Two parameters, not one: a null timestamp with an id is a position inside the never-seen block, and a null
        // timestamp with no id is the start. Collapsing them would restart the read at the first page forever.
        p_after_last_seen_at: cursor?.lastSeenAt ?? null,
        p_after_id: cursor?.id ?? null,
        // The phase flag is what moves the walk from the never-seen rows to the dated ones. Without it a null head
        // longer than a page ends the read early and reports a clean end.
        p_nulls_done: phase === 'dated',
      });
      // No error and no rows array is an answer nobody gave, not an empty set (row 327), same as the query path.
      if (!rpc.error && !Array.isArray(rpc.data)) {
        return { data: null, error: { message: NO_ROWS_ANSWER } };
      }
      return { data: (rpc.data ?? null) as any[] | null, error: rpc.error };
    };
    const firstRequest = Math.min(EXPIRY_PAGE_SIZE, expiryBound);
    const firstPage = await readFunctionPage(null, firstRequest, 'nulls');
    if (!firstPage.error) {
      // A short first page ends the null phase rather than the set, so the drain continues in the dated phase.
      const firstRows = firstPage.data ?? [];
      expiryDrain = await drainExpiryPages(readFunctionPage, {
        pageSize: EXPIRY_PAGE_SIZE,
        maxRows: expiryBound,
        resume: { rows: firstRows, pagesRead: 1, phase: firstRows.length < firstRequest ? 'dated' : 'nulls' },
      });
      res = { data: expiryDrain.rows, error: null };
      console.log(
        `   - [Cleanup] Expiry candidates read through job_expiry_candidates over ${expiryDrain.pagesRead} page(s) (boards seen in the last 7 days are excluded).`
      );
    } else if (isFunctionMissingError(firstPage.error)) {
      // Not applied, and that is only safe while the shield is not needed. With board-seen on the shield IS the read,
      // so a missing function is a failed run, not a fallback (24 Dec 2026).
      if (boardSeenOn) {
        return refuseUnshielded(
          `${BOARD_SEEN_FLAG} is on but job_expiry_candidates is not applied (${firstPage.error.message}), so the board-seen ` +
            `shield cannot be applied. Expiring nothing this pass rather than reading unshielded candidates.`
        );
      }
      // Not applied: the query this file has always used, unchanged.
      console.log('   - [Cleanup] job_expiry_candidates is not applied; reading candidates with the existing query.');
      expiryReadSource = 'query';
      expiryDrain = await readExpiryCandidates(expirySelect, { pageSize: EXPIRY_PAGE_SIZE, maxRows: expiryBound });
      res = { data: expiryDrain.rows, error: expiryDrain.error };
    } else {
      // Any other failure is not "not applied". Report the stage and expire nothing: a candidate set nobody read is
      // not evidence about any job.
      const why = firstPage.error?.message ?? NO_ROWS_ANSWER;
      console.error(`\u274c [Cleanup] job_expiry_candidates failed:`, why);
      failures.push({ stage: "select-expired", message: why });
      functionReadFailed = true;
      res = { data: [], error: null };
      expiryDrain = { rows: [], error: null, pagesRead: 0, reachedEnd: false, truncated: false };
    }
  } else {
    expiryDrain = await readExpiryCandidates(expirySelect, { pageSize: EXPIRY_PAGE_SIZE, maxRows: expiryBound });
    res = { data: expiryDrain.rows, error: expiryDrain.error };
  }
  // A LIVE read that stopped at its bound covered one run's worth, and says so. The dry run's read stops at the same
  // bound by design - it is reporting one run - so hitting it is not a truncation there, and the backlog it prints is
  // an exact count rather than a floor.
  const expiryTruncated = !dryRun && expiryDrain.truncated;
  if (expiryTruncated) {
    console.warn(
      `   ⚠️ [Cleanup] Read stopped at ${readCeiling.toLocaleString()} row(s) without reaching the end of the set; ` +
        `this run covered one run's worth, not all of it.` +
        (readCeiling < expiryBound
          ? ` The API returns at most ${API_MAX_ROWS_PER_RESPONSE.toLocaleString()} rows per response, below this ` +
            `run's ${expiryBound.toLocaleString()}-row bound.`
          : '')
    );
  }
  // Row 327: a failed read has no count, and "0 candidate row(s) over 0 page(s)" was read as one.
  console.log(
    functionReadFailed || res.error
      ? '   - [Cleanup] Expiry read: FAILED, so this read has no candidate count.'
      : `   - [Cleanup] Expiry read: ${res.data.length} candidate row(s) over ${expiryDrain.pagesRead} page(s)` +
        (expiryDrain.reachedEnd
          ? ', reached the end of the set'
          : `, read ${res.data.length} of at most ${readCeiling.toLocaleString()} and did NOT reach the end of the set`)
  );

  // The backlog, counted rather than drained. Same predicate as the read above; the database does the counting and
  // returns no rows, so this costs one statement instead of 189 pages of them.
  let backlogCandidates: number | null = null;
  if (dryRun && expiryReadSource === 'function') {
    // Its own function, and its own call (23 Dec 2026): the backlog is the whole filtered set, the read is one run's
    // worth of it, and counting the set inside the read made every page pay for a count over everything. Same window,
    // same predicate, no rows - so the number still cannot describe a candidate set the read did not use.
    const counted = await supabase.rpc('job_expiry_candidate_count', {
      p_now: nowIso,
      p_unseen_cutoff: unseenCutoff,
      p_posted_cutoff: postedCutoff,
      p_usable_floor: usablePostedFloor,
      p_skip_unseen: skipUnseenCheck,
    });
    // The function returns bigint, which arrives as a number. Number() is not used on it, because it turns null, "",
    // false and [] into a finite 0, and that 0 printed as a measurement (row 327).
    const value = typeof counted.data === 'number' ? counted.data : Number.NaN;
    if (counted.error) {
      console.error(`\u274c [Cleanup] Failed to count the expiry backlog:`, counted.error.message);
      failures.push({ stage: "count-backlog", message: counted.error.message });
    } else if (!Number.isFinite(value)) {
      // Not a number is not a zero. Absent-returned-as-null is the likeliest shape of a broken count.
      const why = `job_expiry_candidate_count returned ${JSON.stringify(counted.data ?? null)}, which is not a count`;
      console.error(`\u274c [Cleanup] ${why}`);
      failures.push({ stage: "count-backlog", message: why });
    } else {
      backlogCandidates = value;
      console.log(`   - [Cleanup] Expiry backlog: ${value.toLocaleString()} candidate row(s) (counted by job_expiry_candidate_count).`);
    }
  } else if (dryRun) {
    const counted = await countExpiryCandidates(supabase, window);
    if (counted.error) {
      console.error(`❌ [Cleanup] Failed to count the expiry backlog:`, counted.error.message);
      failures.push({ stage: "count-backlog", message: counted.error.message });
    } else if (counted.count === null) {
      // Row 330: a count that came back absent is not a count of zero. countExpiryCandidates answers null rather than
      // a number when the database returns no count, and this branch used to hand that null straight to
      // backlogCandidates, where the run summary cannot tell "nothing to expire" from "we could not ask".
      const why = `the expiry backlog count returned null, which is not a count`;
      console.error(`❌ [Cleanup] ${why}`);
      failures.push({ stage: "count-backlog", message: why });
    } else {
      backlogCandidates = counted.count;
    }
  }

  if (res.error && res.error.message.includes('does not exist')) {
    console.warn(`   ⚠️ [Cleanup] Notice: 'is_active' or 'posted_at' column not yet migrated. Falling back to status='active'.`);
    if (skipUnseenCheck) {
      console.log(`   ✨ [Cleanup] Unseen check skipped under destructive safety.`);
      expiredJobs = [];
      selectExpiredError = null;
    } else {
      const fallbackRes = await supabase
        .from('jobs')
        .select('id, title, company, source, source_id, source_type, last_seen_at')
        .eq('status', 'active')
        .lt('last_seen_at', unseenCutoff)
        .limit(1000);
      expiredJobs = fallbackRes.data;
      selectExpiredError = fallbackRes.error;
    }
  } else {
    expiredJobs = res.data;
    selectExpiredError = res.error;
  }

  const jobsToExpire: any[] = [];
  const preservedBoardJobs: any[] = [];
  /** Rows the unseen rule would have expired but could not, because their board's last read was not complete. */
  const shieldedByReadJobs: any[] = [];

  // Read acceptance: which of these rows' boards were read completely inside the window. A complete recent read is the
  // only thing that authorizes an expiry now - of an unseen row, and since 23 Dec of a row past its expires_at too - so
  // the index is built once per pass from the evidence the ingest already writes per board fetch. It is loaded for
  // EVERY pass, including the dispatched shape that used to skip it, because that shape's rows are exactly the ones the
  // date rule was expiring unread.
  //
  // A failed read leaves the index undefined, and undefined now shields rather than permits: no row is expired on a
  // date or on an absence this pass. That is loud on purpose - a cleanup that expires nothing is a number the owner can
  // see, where a cleanup that expires live jobs is one nobody notices until the feed is empty.
  let readAcceptance: ReadAcceptanceIndex | undefined;
  if (expiredJobs && expiredJobs.length > 0) {
    const reads = await loadBoardReads(supabase, expiredJobs, unseenCutoff);
    if (reads === null) {
      console.warn('   ⚠️ [Cleanup] Fetch evidence unreadable: NO row is expired on a date or on an absence this pass (23 Dec).');
    } else {
      readAcceptance = buildReadAcceptance(reads);
      console.log(
        `   - [Cleanup] Read acceptance: ${reads.length} board read(s) inside the unseen window govern ${expiredJobs.length} candidate row(s)`
      );
    }
  }
  // Board liveness, loaded once per pass and only when the flag is on (24 Dec 2026). Null on any problem, and null
  // means every exemption falls back to `last_seen_at` - the pre-flag behaviour, which is always safe. It is never
  // read as "no board was read".
  let boardSeen: BoardSeenIndex | undefined;
  if (boardSeenOn && expiredJobs && expiredJobs.length > 0) {
    const loaded = await loadBoardSeenWindow(
      supabase,
      expiredJobs.map((j: any) => j.source_id),
      nowIso
    );
    if (loaded === null) {
      console.warn(
        '   \u26a0\ufe0f [Cleanup] Board liveness unreadable: every exemption falls back to last_seen_at this pass.'
      );
    } else {
      boardSeen = loaded;
      console.log(
        `   - [Cleanup] Board liveness: ${loaded.size} board(s) read inside ${BOARD_SEEN_WINDOW_DAYS} days govern ${expiredJobs.length} candidate row(s)`
      );
    }
  }
  // What ONE run would actually act on, and what a dry run must therefore report (main, 19 Dec). The dry run reads up
  // to drainMaxRows candidates while a real run stops at MAX_EXPIRY_ROWS_PER_RUN, so below the real bound the two
  // agree and above it the dry run reports a number no single run will ever act on - the reader decides on that number.
  // The candidate read is ordered (last_seen_at, id), and it is now the same read in both paths: the dry run reads
  // MAX_EXPIRY_ROWS_PER_RUN candidates, exactly the rows a real run reads, so the ids below are that set by
  // construction. The acceptance test pins that the two sets are identical, not merely the same size.
  const firstPassCandidates = dryRun ? Math.min(expiredJobs?.length ?? 0, MAX_EXPIRY_ROWS_PER_RUN) : 0;
  const firstPassExpireIds: string[] = [];

  if (selectExpiredError) {
    console.error(`❌ [Cleanup] Failed to query expired jobs:`, selectExpiredError.message);
    failures.push({ stage: "select-expired", message: selectExpiredError.message });
  } else if (expiredJobs && expiredJobs.length > 0) {
    for (const [index, job] of expiredJobs.entries()) {
      // One decision, in one place, exported so the rule can be tested without a database: see decideExpiry.
      const decision = decideExpiry(job, {
        nowIso, unseenCutoff, postedCutoff, usablePostedFloor, skipUnseenCheck, unseenExpiryDays, maxPostedDays, isUsablePostedAt, readAcceptance,
        boardSeen, boardSeenNow: nowIso,
      });
      if (decision.preserved) {
        // The 23 Dec gate reports "the source read is not accepted" in its own words; both spellings belong in the same
        // bucket, or a dry run's shielded count would miss every date-rule row.
        const bucket = decision.reason.includes('not accepted') ? shieldedByReadJobs : preservedBoardJobs;
        bucket.push({
          id: job.id,
          title: job.title,
          company: job.company,
          source: job.source,
          posted_at: job.posted_at,
          last_seen_at: job.last_seen_at,
          reason: decision.reason,
        });
        continue;
      }
      if (decision.expire) {
        jobsToExpire.push({ ...job, expiration_reason: decision.reason });
        // Only the first run's worth: a real run stops reading at this bound, so a row beyond it is not something this
        // run would act on whatever the dry run says about the backlog.
        if (dryRun && index < MAX_EXPIRY_ROWS_PER_RUN) firstPassExpireIds.push(String(job.id));
      }
    }

    if (shieldedByReadJobs.length > 0) {
      const shownShielded = shieldedByReadJobs.slice(0, PRESERVED_LIST_LIMIT);
      console.log(
        `\n🛡️ [Cleanup] Kept ${shieldedByReadJobs.length} job(s) the unseen rule could not expire: their board's last ` +
          `read was not a complete one` +
          (dryRun ? ` (within this run's first ${MAX_EXPIRY_ROWS_PER_RUN.toLocaleString()} candidate(s))` : '') +
          ':'
      );
      for (const p of shownShielded) {
        console.log(`   - [SHIELDED] "${p.title}" at ${p.company} (${p.source}) | ${p.reason}`);
      }
      if (shieldedByReadJobs.length > shownShielded.length) {
        console.log(`   ... and ${shieldedByReadJobs.length - shownShielded.length} more shielded row(s), counted but not listed.`);
      }
    }

    if (preservedBoardJobs.length > 0) {
      // The count is the fact; the list is a sample. A first pass of 10,000 candidates is about 92% preserved rows, and
      // 9,000 lines of them bury the number the reader came for (and overflow a suite runner's output buffer).
      const shown = preservedBoardJobs.slice(0, PRESERVED_LIST_LIMIT);
      console.log(
        `\n🛡️ [Cleanup] Protected ${preservedBoardJobs.length} open board jobs from 45-day posted_at expiration` +
          (dryRun ? ` (within this run's first ${MAX_EXPIRY_ROWS_PER_RUN.toLocaleString()} candidate(s))` : '') +
          ':'
      );
      for (const p of shown) {
        console.log(`   - [PRESERVED] "${p.title}" at ${p.company} (${p.source}) | posted: ${p.posted_at} | last_seen: ${p.last_seen_at}`);
      }
      if (preservedBoardJobs.length > shown.length) {
        console.log(`   ... and ${preservedBoardJobs.length - shown.length} more preserved row(s), counted but not listed.`);
      }
    }

    if (jobsToExpire.length > 0) {
      if (dryRun) {
        // A dry run is a decision aid, so it reports one run's rows by source and rule rather than thousands of lines of
        // individual jobs.
        const summary = summariseExpiry(jobsToExpire);
        const totals = summary.reduce((acc, row) => ({
          rows: acc.rows + row.rows, unseen: acc.unseen + row.unseen, maxAge: acc.maxAge + row.maxAge, expiresAt: acc.expiresAt + row.expiresAt,
        }), { rows: 0, unseen: 0, maxAge: 0, expiresAt: 0 });
        // What a run does, and what it has left to do, are two different numbers and the log says which is which. A run
        // starts at the head of the queue, so its own number stays about the same until the queue moves; the backlog is
        // a count of candidates, not of deaths, because whether a candidate is dead is only decided for the rows a run
        // actually reads.
        // Which read produced these numbers, said next to them: a dry run that took the old path describes a candidate
        // set the new path would not read, and the two are indistinguishable from the counts alone.
        console.log(
          `\n🧭 [Cleanup] DRY RUN candidate read: ${
            expiryReadSource === 'function'
              ? 'job_expiry_candidates (the new path: boards read in the last 7 days are excluded)'
              : 'the existing PostgREST predicate (the new path was not used)'
          }.`
        );
        console.log(
          `\n📋 [Cleanup] DRY RUN: a run takes about ${firstPassExpireIds.length} active job(s) - the first ${firstPassCandidates.toLocaleString()} candidate(s) ${dryRunCandidateOrderPhrase(expiryReadSource)}, ` +
            `which is exactly what a live run reads (its bound is ${MAX_EXPIRY_ROWS_PER_RUN.toLocaleString()} rows). ` +
            `${totals.unseen} unseen beyond ${unseenExpiryDays} days, ${totals.maxAge} past the ${maxPostedDays}-day max age, ${totals.expiresAt} past expires_at. ` +
            `Preserved ${preservedBoardJobs.length} open board job(s) the 45-day rule would otherwise have expired.`
        );
        console.log(
          backlogCandidates === null
            ? '   Backlog: not counted - see the count-backlog failure above.'
            : `   Backlog right now: ${backlogCandidates.toLocaleString()} candidate row(s) match the expiry rules (exact count, the same predicate this read uses).`
        );
        console.log(
          '   That backlog is candidates, not expiries: a candidate is judged only when a run reads it, and a run starts at the head of the queue. ' +
            `So "a run takes about ${firstPassExpireIds.length}" stays about right until the queue moves, and the backlog shrinks by roughly that much per run.`
        );
        console.log(`   ${'source'.padEnd(28)} ${'rows'.padStart(7)} ${'unseen'.padStart(8)} ${'max-age'.padStart(8)} ${'expires'.padStart(8)}`);
        for (const row of summary.slice(0, 40)) {
          console.log(`   ${row.source.slice(0, 28).padEnd(28)} ${String(row.rows).padStart(7)} ${String(row.unseen).padStart(8)} ${String(row.maxAge).padStart(8)} ${String(row.expiresAt).padStart(8)}`);
        }
        if (summary.length > 40) console.log(`   ... ${summary.length - 40} more sources`);
        console.log('   The table is one run\'s rows, not the backlog: it is what the first pass would deactivate. These are postings the sources have rotated past; expiring them is correct, not a regression.');
      } else {
        console.log(`\n📋 [Cleanup] Listing ${jobsToExpire.length} active jobs to be deactivated/expired:`);
        for (const j of jobsToExpire) {
          console.log(`   - [EXPIRE] "${j.title}" at ${j.company} (${j.source}) | reason: ${j.expiration_reason}`);
        }
      }

      // The dry run's number. The live path recomputes it from what the updates actually wrote, because the write
      // guard can hold a row back and a run must not claim an expiry it did not perform.
      markedExpired = jobsToExpire.length;
      // How often a chunk had to be sent twice because Postgres aborted it as a deadlock loser. Reported per run so
      // "rare as predicted" is a number and not an opinion.
      if (deadlockRetried > 0) {
        console.log(`   [Cleanup] ${deadlockRetried} expiry chunk(s) hit a deadlock (40P01) and were retried once.`);
      }

      if (!dryRun) {
        markedExpired = 0;
        // The stamp rides in the SAME update that expires the row (owner, 25 Dec 2026). `expired_at` and
        // `expiry_reason` are the only record of why a row went, and a large share of the corpus reaches its expiry
        // date at once: after that, an expired row with no reason cannot be told apart from one that was lost. No
        // second write and no backfill - a row already gone has no reason to record.
        //
        // The per-day histogram, measured 26 Dec 2026 over active rows (snapshot, not a law - it moves every day):
        //   29 Dec 91,709 | 30 Dec 217,442 | 31 Dec 137,754 | 1 Jan 105,715   (29+30 Dec = 309,151)
        // This comment used to read "520,854 rows reach their expiry date on 29 Dec", which matched neither 29 Dec
        // alone (91,709) nor 29 Dec onward through 1 Jan (552,620), and was planned from anyway. Two things it also
        // left out, both of which decide how many of those rows actually expire: a date only acts on a board whose
        // last read inside the unseen window was COMPLETE (readAcceptance.ts, 23 Dec), and a row the complete read
        // did not list was already expired by the ingest's own board sweep. Measured 26 Dec: of the 309,151 rows
        // dated 29-30 Dec, 142,005 sit on a board with a complete read inside the 7-day window, 3,014 have no
        // evidence at all and are shielded, and the rest are on boards read incompletely. The dated cohort is a
        // population to be careful with, not a deletion forecast.
        //
        // The column holds the BUCKET the reason falls into (expiryReasonBucket: unseen | max-age | expires_at), not
        // the full sentence: the sentence carries the row's own dates and read verdict, so keying writes by it would
        // make every row its own update. The sentence stays in the log, where it already is.
        const chunkSize = 200;
        const idsByReason = new Map<ExpiryReasonBucket, string[]>();
        for (const j of jobsToExpire) {
          const reason = expiryReasonBucket(String(j.expiration_reason ?? ''));
          const bucket = idsByReason.get(reason);
          if (bucket) bucket.push(String(j.id));
          else idsByReason.set(reason, [String(j.id)]);
        }
        for (const [reason, ids] of idsByReason) {
          // Sorted before sending (owner, 25 Dec 2026): two concurrent chunk updates over overlapping sets then walk
          // in the same order and cannot deadlock with each other at all. That removes the cleanup-to-cleanup cycle
          // entirely, leaving only cleanup versus ingest, which the one retry below covers.
          const sortedIds = [...ids].sort();
          for (let i = 0; i < sortedIds.length; i += chunkSize) {
            const chunk = sortedIds.slice(i, i + chunkSize);
            const updatePayload: Record<string, any> = { status: 'expired', expired_at: nowIso, expiry_reason: reason };
            if (!res.error) updatePayload.is_active = false;

            // Only the STATEMENT is wrapped, never the loop or the tally: this update is idempotent (it sets the same
            // columns on the same ids), so a statement Postgres aborted as the loser of a deadlock can be sent again.
            //
            // 28 Dec 2026: the rule that expired these rows is re-asserted in the UPDATE's own WHERE. Paging widened the
            // window between reading a row and writing it from one call to up to ten, and the write carried no guard at
            // all - a row read on page one that a crawl re-sees before the write would be expired on a stamp it no
            // longer carries. One predicate per reason bucket costs nothing here, because the loop already groups by
            // bucket. `.select('id')` is what makes the tally the number actually written: a guard that holds a row
            // back must not be reported as an expiry.
            const sendChunk = () =>
              expiryUpdateQuery(supabase, chunk, updatePayload, reason, window).select('id');

            let { data: updatedRows, error: updateError } = await sendChunk();
            if (updateError && isDeadlockError(updateError)) {
              // One retry, jittered: the loser re-entering at the same instant re-deadlocks on the same rows. A second
              // 40P01 is counted as a write failure exactly as before - two in a row means the ordering conflict is
              // structural, not a race.
              deadlockRetried += 1;
              await new Promise((r) => setTimeout(r, deadlockRetryDelayMs()));
              ({ data: updatedRows, error: updateError } = await sendChunk());
            }

            if (updateError) {
              console.error(`❌ [Cleanup] Failed marking batch inactive:`, updateError.message);
              failures.push({ stage: "mark-inactive", message: updateError.message });
            } else {
              const wrote = (updatedRows ?? []) as Array<{ id: string }>;
              markedExpired += wrote.length;
              expiryGuardHeld += chunk.length - wrote.length;
            }
          }
        }
        console.log(`   ✅ Marked ${markedExpired} jobs as is_active = false / expired.`);
        if (expiryGuardHeld > 0) {
          console.log(
            `   [Cleanup] ${expiryGuardHeld} row(s) were re-read before the write and no longer met the rule that selected them (a crawl re-sees a row and moves its stamp); they were left active and are judged again next run.`
          );
        }
      } else {
        console.log(`   [DRY RUN] Would mark ${markedExpired} jobs as is_active = false.`);
      }
    } else {
      console.log(`   ✨ No active jobs found matching expiration criteria.`);
    }
  } else if (!functionReadFailed) {
    console.log(`   ✨ No active jobs found matching expiration criteria.`);
  }

  // Find inactive jobs eligible for permanent deletion
  let purgeJobs: any[] | null = null;
  let selectPurgeError: any = null;
  let purgeBacklog: number | null = null;

  // One definition of the purge candidate set, as for expiry: the live read and the dry-run count both use it.
  const purgeSelect = () =>
    // `source_id` is what attributes a row to a board, and the purge is now gated on that board's last read, so a
    // select without it would leave every row unattributed and the gate would answer for none of them.
    purgeCandidateQuery(supabase, deleteCutoff, 'id, title, company, source, source_id, last_seen_at, status').order('id', {
      ascending: true,
    });

  if (dryRun) {
    // The purge backlog is a count for the same reason the expiry backlog is. This read timed out at the same
    // ~189,000-row mark as the expiry read, and a dry run has no use for the rows themselves: it deletes nothing.
    const counted = await countPurgeCandidates(supabase, deleteCutoff);
    if (counted.error) {
      console.error(`❌ [Cleanup] Failed to count the purge backlog:`, counted.error.message);
      failures.push({ stage: "count-purge", message: counted.error.message });
    } else {
      purgeBacklog = counted.count;
    }
  } else {
    const purgeRes = await purgeSelect().limit(PURGE_ROWS_PER_RUN);
    if (purgeRes.error && purgeRes.error.message.includes('does not exist')) {
      const fallbackPurge = await supabase
        .from('jobs')
        .select('id, title, company, source, source_id, last_seen_at, status')
        .eq('status', 'expired')
        .lt('last_seen_at', deleteCutoff)
        .limit(PURGE_ROWS_PER_RUN);
      purgeJobs = fallbackPurge.data;
      selectPurgeError = fallbackPurge.error;
    } else {
      purgeJobs = purgeRes.data;
      selectPurgeError = purgeRes.error;
    }
  }

  if (selectPurgeError) {
    console.error(`❌ [Cleanup] Failed to query purge candidates:`, selectPurgeError.message);
    failures.push({ stage: "select-purge", message: selectPurgeError.message });
  } else if (dryRun) {
    if (purgeBacklog === null) {
      console.log(`   [DRY RUN] Purge backlog not counted - see the count-purge failure above.`);
    } else {
      // Same distinction as the expiry number: what the backlog holds, and what one run takes from it.
      permanentlyDeleted = purgeBacklog;
      console.log(
        `\n🗑️ [Cleanup] DRY RUN: ${purgeBacklog.toLocaleString()} inactive/expired job(s) are past the ${permanentDeleteDays}-day purge cutoff right now (exact count). ` +
          `A live run purges the first ${PURGE_ROWS_PER_RUN.toLocaleString()} it reads, so a run takes about ${Math.min(purgeBacklog, PURGE_ROWS_PER_RUN).toLocaleString()} until the backlog clears.`
      );
      // The count above is the candidate predicate, not what a run would delete: the gate is per row and needs that
      // row's board read. Read the same bounded first page a live run would read, and say how much of it survives.
      const purgeSample = await purgeSelect().limit(PURGE_ROWS_PER_RUN);
      if (purgeSample.error) {
        console.warn(`   ⚠️ [Cleanup] DRY RUN: purge sample unreadable, so the gated purge count is unknown: ${purgeSample.error.message}`);
      } else {
        const sampleRows = (purgeSample.data ?? []) as any[];
        const purgeProof = await loadBoardReads(supabase, sampleRows, unseenCutoff);
        const purgeIndex = purgeProof === null ? undefined : buildReadAcceptance(purgeProof);
        const gated = purgeIdsToDelete(sampleRows, purgeIndex);
        purgeRowsShielded = gated.shielded;
        // The same second guard the live path runs, on the sample, so the dry run's number is what a run would delete
        // rather than what the read verdict alone allows.
        let held = { kept: gated.ids.map((id) => ({ id })), skipped: 0, saved: 0, applied: 0, error: null as any };
        if (gated.ids.length > 0) {
          held = await excludeReaderHeldJobs(supabase, gated.ids.map((id) => ({ id })));
          if (held.error) {
            console.error(`❌ [Cleanup] DRY RUN: failed to check saved jobs and applications:`, held.error.message);
            failures.push({ stage: "purge-held", message: `reader-hold check failed: ${held.error.message}` });
          } else {
            purgeSkippedReaderHeld = held.skipped;
          }
        }
        const wouldPurge = held.error ? 0 : held.kept.length;
        console.log(
          `   [DRY RUN] Of the first ${sampleRows.length} candidate(s) a live run reads, ${wouldPurge} would be purged: ` +
            `${gated.shielded} held back by the read verdict (${Object.entries(gated.verdicts).map(([v, n]) => `${v}: ${n}`).join(', ') || 'none'}), ` +
            `${held.skipped} held back because a reader holds them (${held.saved} saved, ${held.applied} applied).` +
            (purgeProof === null ? ' The evidence read failed, so a live run would purge none of them.' : '') +
            (held.error ? ' The reader-hold check failed, so a live run would purge none of them.' : '')
        );
      }
    }
  } else if (purgeJobs && purgeJobs.length > 0) {
    // The purge's own proof read. Separate from the expiry pass's index on purpose: these rows are read after the
    // expiry stage, they can belong to boards the expiry candidates never touched, and a shared index would silently
    // answer "unread" for every one of them.
    const purgeProof = await loadBoardReads(supabase, purgeJobs, unseenCutoff);
    let purgeIndex: ReadAcceptanceIndex | undefined;
    if (purgeProof === null) {
      console.warn(
        `   ⚠️ [Cleanup] Fetch evidence unreadable: NOTHING is purged this pass (${purgeJobs.length} candidate(s) held back).`
      );
      failures.push({
        stage: "purge-proof",
        message: `fetch evidence unreadable; ${purgeJobs.length} purge candidate(s) were not deleted`,
      });
    } else {
      purgeIndex = buildReadAcceptance(purgeProof);
    }
    const { ids: provenIds, shielded: purgeShielded, verdicts: purgeVerdicts } = purgeIdsToDelete(purgeJobs, purgeIndex);
    purgeRowsShielded = purgeShielded;
    // Second guard, on the survivors of the first: a row a reader holds is not purged even when a complete read proves
    // its board no longer lists it. The two guards answer different questions ("is it gone?" and "did a person keep
    // it?") and both have to pass, so this runs on the proven ids rather than on the whole candidate page.
    let idsToPurge: string[] = provenIds;
    if (provenIds.length > 0) {
      const held = await excludeReaderHeldJobs(supabase, provenIds.map((id) => ({ id })));
      if (held.error) {
        console.error(`❌ [Cleanup] Failed to check saved jobs and applications before purging:`, held.error.message);
        failures.push({ stage: "purge-held", message: `reader-hold check failed: ${held.error.message}` });
        idsToPurge = [];
      } else {
        idsToPurge = held.kept.map((j) => String(j.id));
        purgeSkippedReaderHeld = held.skipped;
        if (held.skipped > 0) {
          console.log(
            `   ↷ [Purge Skip] ${held.skipped} job(s) kept because a reader holds them (${held.saved} saved, ${held.applied} applied)`
          );
        }
      }
    }
    permanentlyDeleted = idsToPurge.length;
    console.log(
      `\n🗑️ [Cleanup] ${purgeJobs.length} inactive/expired job(s) past the ${permanentDeleteDays}-day purge cutoff; ` +
        `${permanentlyDeleted} will be deleted, ${purgeShielded} held back by the read verdict (${Object.entries(purgeVerdicts).map(([v, n]) => `${v}: ${n}`).join(', ')})${purgeSkippedReaderHeld > 0 ? `, ${purgeSkippedReaderHeld} held back because a reader holds them` : ''}.`
    );
    const purgeById = new Map(purgeJobs.map((j) => [j.id, j]));
    for (const id of idsToPurge) {
      const p = purgeById.get(id) ?? ({} as any);
      console.log(`   - [PURGE] "${p.title || id}" at ${p.company || 'Unknown'} (${p.source || 'N/A'}) | status: ${p.status} | last_seen: ${p.last_seen_at}`);
    }

    {
      const chunkSize = 200;
      for (let i = 0; i < idsToPurge.length; i += chunkSize) {
        const chunk = idsToPurge.slice(i, i + chunkSize);
        const { error: deleteError } = await supabase.from('jobs').delete().in('id', chunk);
        if (deleteError) {
          console.error(`❌ [Cleanup] Failed deleting purge batch:`, deleteError.message);
          failures.push({ stage: "delete-purge", message: deleteError.message });
        }
      }
      console.log(`   🗑️ Permanently deleted ${permanentlyDeleted} expired records.`);
    }
  } else {
    console.log(`   ✨ No old inactive jobs need permanent purging.`);
  }

  return {
    markedExpired,
    deadlockRetried,

    permanentlyDeleted,
    preservedBoardJobs: preservedBoardJobs.length,
    purgeRowsShielded,
    ...(purgeSkippedReaderHeld > 0 ? { purgeSkippedReaderHeld } : {}),
    failures,
    ...(expiryTruncated ? { truncated: true, truncationBound: readCeiling } : {}),
    // Additive and always present on a run that got as far as reading: the paging the read actually did, so a cell can
    // tell a stop-on-short-page from a stop-at-one-page and from a loop that kept asking.
    ...(expiryDrain ? { expiryPagesRead: expiryDrain.pagesRead, expiryReachedEnd: expiryDrain.reachedEnd } : {}),
    ...(dryRun ? { backlogCandidates, purgeBacklogCandidates: purgeBacklog } : {}),
    expiryReadSource,
    // A dry run's answer to "what would one run do", in the order a run would act on it. The acceptance test compares
    // these ids with the ids a real run expires over the same corpus; they must be identical, not just equal in count.
    ...(dryRun ? { dryRunFirstPass: { candidates: firstPassCandidates, expireIds: firstPassExpireIds } } : {}),
  };
}
