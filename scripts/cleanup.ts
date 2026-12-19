import { SupabaseClient } from '@supabase/supabase-js';
import { extractRunCoverage } from '../src/lib/observability/sourceHealth';
import { isEmployerAtsSourceType } from '../src/lib/jobs/atsSourceTypes';

export interface UnseenCleanupSafetyCheckParams {
  isScheduled: boolean;
  isSeed: boolean;
  sourceFilter: string | null;
  capArgPresent: boolean;
  capValue: number;
  expectedShards?: number;
  runs?: readonly any[];
  cycleId?: string | null;
}

/**
 * Determines whether destructive unseen expiration cleanup is safe to perform.
 * Per reviewer rules: Only do global unseen cleanup for a complete scheduled corpus
 * run (all 6 shards, no source filter, no cap, scheduled mode). Otherwise skip unseen cleanup.
 */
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

  // 4. All 6 shards complete and successful
  const expectedShards = params.expectedShards ?? 6;
  if (!params.runs || params.runs.length === 0) {
    return { allowed: false, reason: "Incomplete run: no ingest_runs recorded for cycle." };
  }

  // Filter runs for the given cycleId if specified
  const cycleRuns = params.cycleId
    ? params.runs.filter((r) => {
        const cov = extractRunCoverage(r);
        return cov?.cycle_id === params.cycleId;
      })
    : params.runs;

  const shardMap = new Map<number, any>();
  for (const r of cycleRuns) {
    const cov = extractRunCoverage(r);
    const sId = typeof cov?.shard_id === "number" ? cov.shard_id : 0;
    const existing = shardMap.get(sId);
    if (!existing || r.status === "success") {
      shardMap.set(sId, r);
    }
  }

  const missingShards: number[] = [];
  for (let s = 0; s < expectedShards; s++) {
    if (!shardMap.has(s)) {
      missingShards.push(s);
    }
  }
  if (missingShards.length > 0) {
    return {
      allowed: false,
      reason: `Incomplete scheduled run: expected ${expectedShards} shards, received ${shardMap.size} (missing shard(s): ${missingShards.join(", ")}).`,
    };
  }

  const nonSuccessShards: number[] = [];
  shardMap.forEach((r, sId) => {
    if (r.status !== "success") {
      nonSuccessShards.push(sId);
    }
  });
  if (nonSuccessShards.length > 0) {
    return {
      allowed: false,
      reason: `Incomplete scheduled run: non-success or failing shard(s): ${nonSuccessShards.join(", ")}.`,
    };
  }

  return {
    allowed: true,
    reason: `Complete scheduled corpus run verified (${expectedShards}/${expectedShards} shards successful).`,
  };
}

/**
 * Read every page of a query instead of the first 1,000 rows.
 *
 * Only the dry run uses this, and it exists because the 1,000-row limit made a dry run lie: on 13 Dec 2026 the
 * corpus held 11,073 active jobs past the unseen cutoff, and the capped read would have reported 1,000 - the number
 * the owner would have read before deciding whether to re-enable cleanup. The dry path writes nothing, so draining
 * costs time rather than data.
 */
export async function drainPages<T>(
  build: (from: number, to: number) => any,
  pageSize = 1000,
  maxRows = DRAIN_MAX_ROWS
): Promise<{ rows: T[]; error: any; truncated: boolean }> {
  const rows: T[] = [];
  let truncated = false;
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await build(from, from + pageSize - 1);
    if (error) return { rows, error, truncated: false };
    const batch = (data ?? []) as T[];
    rows.push(...batch);
    if (batch.length < pageSize) return { rows, error: null, truncated: false };
    // The loop can end because the set ended (short page above) or because the bound was reached. Only the
    // second is a truncation, and it has to be said out loud: a capped read that reports itself as complete is
    // the defect this helper exists to prevent.
    truncated = from + pageSize >= maxRows;
  }
  return { rows, error: null, truncated };
}

/** Where the expiry read stopped: the (posted_at, id) of the last row it examined. */
export interface ExpiryCursor {
  postedAt: string | null;
  id: string;
}

/**
 * The PostgREST filter that continues after one dated row.
 *
 * It has to admit the null tail as well: posted_at sorts last, so rows with a null posted_at (they qualify through
 * expires_at or last_seen_at) are never in the first page, and every comparison against null is null, so
 * `posted_at.gt.X` alone would never return them on any later page either. A read that stops at the dated rows
 * while the null tail is still unread would report "reached the end of the set" over rows it never examined.
 */
export function expiryCursorFilter(cursor: ExpiryCursor): string {
  return `posted_at.gt.${cursor.postedAt},and(posted_at.eq.${cursor.postedAt},id.gt.${cursor.id}),posted_at.is.null`;
}

export const EXPIRY_PAGE_SIZE = 1000;

/**
 * Read the expiry candidates a page at a time, each page continuing after the last row the previous one examined.
 *
 * The read used to be one .limit(1000) with no cursor, and the open-board exemption preserves about 92% of the
 * candidate set, so a run examined 1,000 rows, preserved ~925 of them and expired ~75 - and the same 1,000 came
 * back on the next run. Ordering by (posted_at, id) and continuing past the last row makes the window move through
 * the set whatever the exemption decides about each row: a preserved row costs its own slot once, not every run.
 *
 * The bound is in ROWS, not pages, and it is the same bound the rest of cleanup uses: the dry run passes
 * drainMaxRows and the live pass passes MAX_EXPIRY_ROWS_PER_RUN. A read that stops at the bound returns
 * `truncated: true`; only a short page or an error means the set itself ended.
 *
 * posted_at can be null (a row can qualify through expires_at or last_seen_at alone) and sorts last, so the null
 * tail continues on id alone rather than on a posted_at comparison that would never be true again.
 */
export async function readExpiryCandidates(
  buildPage: () => any,
  { pageSize = EXPIRY_PAGE_SIZE, maxRows }: { pageSize?: number; maxRows: number }
): Promise<{ rows: any[]; error: any; pagesRead: number; reachedEnd: boolean; truncated: boolean }> {
  const rows: any[] = [];
  let cursor: ExpiryCursor | null = null;
  let pagesRead = 0;
  while (rows.length < maxRows) {
    let query = buildPage();
    if (cursor) {
      query = cursor.postedAt
        ? query.or(expiryCursorFilter(cursor))
        : query.is('posted_at', null).gt('id', cursor.id);
    }
    const requested = Math.min(pageSize, maxRows - rows.length);
    const { data, error } = await query.limit(requested);
    if (error) return { rows, error, pagesRead, reachedEnd: false, truncated: false };
    const page = (data ?? []) as any[];
    rows.push(...page);
    pagesRead += 1;
    // A short page is the end of the set, whatever the bound says.
    if (page.length < requested) return { rows, error: null, pagesRead, reachedEnd: true, truncated: false };
    const last = page[page.length - 1];
    cursor = { postedAt: last?.posted_at ?? null, id: String(last?.id ?? '') };
  }
  // The loop can end because the set ended (handled above) or because the bound was reached. Only the second is a
  // truncation, and it has to be said out loud.
  return { rows, error: null, pagesRead, reachedEnd: false, truncated: true };
}

/** Which of the three expiry rules a reason string belongs to. */
export function expiryReasonBucket(reason: string): 'unseen' | 'max-age' | 'expires_at' {
  if (reason.startsWith('last_seen_at')) return 'unseen';
  if (reason.startsWith('posted_at')) return 'max-age';
  return 'expires_at';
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

/** Rows one live cleanup run may expire. Ten pages of a thousand: enough to drain a backlog over a few runs, small
 *  enough that a run stays a run and not a migration. The dry run is not bounded by this, because the number it
 *  reports is what a reader decides on. */
export const MAX_EXPIRY_ROWS_PER_RUN = 10_000;

/** Rows one paged read may return before it stops and says so. The dry run reads the whole matching set, so this
 *  bound is above any backlog seen so far and exists only to keep a pathological corpus from being read into
 *  memory in one go. When it is reached the read reports `truncated`, and the dry-run summary prints the bound
 *  instead of letting a capped number read as the whole answer. */
export const DRAIN_MAX_ROWS = 500_000;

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
  /** Row bound for the DRY RUN's paged read. Above it the run reports `truncated` rather than a complete count.
   *  It never bounds a live run: that has its own budget, MAX_EXPIRY_ROWS_PER_RUN. */
  drainMaxRows?: number;
  dryRun?: boolean;
  skipUnseenCheck?: boolean; // destructive safety: skips last_seen_at expiration during seed/partial runs
}

/** A stage that did not do its job. Reported, not swallowed: a cleanup that half-ran used to exit 0. */
export interface CleanupFailure {
  stage: "select-expired" | "mark-inactive" | "select-purge" | "delete-purge";
  message: string;
}

export interface CleanupResult {
  markedExpired: number;
  permanentlyDeleted: number;
  preservedBoardJobs?: number;
  /** Every stage that failed. Empty means the run did all of its work. */
  failures: CleanupFailure[];
  /** True when a paged read stopped at its row bound, so the counts above are a floor and not the whole set. */
  truncated?: boolean;
  /** The bound that was reached, when truncated. */
  truncationBound?: number;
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
  job: { id?: string; source?: string; source_type?: string; expires_at?: string | null; last_seen_at?: string | null; posted_at?: string | null },
  ctx: {
    nowIso: string;
    unseenCutoff: string;
    postedCutoff: string;
    usablePostedFloor: string;
    skipUnseenCheck: boolean;
    unseenExpiryDays: number;
    maxPostedDays: number;
    isUsablePostedAt: (postedAt: string, floor: string) => boolean;
  }
): ExpiryDecision {
  const keep = { expire: false, reason: "", preserved: false };
  // An open board job seen inside the window is alive, whichever date field says otherwise. Set here rather than
  // returned, so the rules below still get their say: a job that is ALSO unseen or past max age is judged by them.
  let preservedByBoard = false;
  // 1. Explicit expiration timestamp passed
  if (job.expires_at && job.expires_at < ctx.nowIso) {
    // The same exemption rule 3 carries, for the same reason. `expires_at` is not proof of death: on 18 Dec 2026,
    // 4,490 of the 4,535 active rows past it had been seen on their board inside seven days (3,427 inside one day),
    // and five of five sampled were postings the board was still listing. Expiring them would have deactivated live
    // openings to close a handful that were genuinely finished. A job the board has dropped stops updating
    // last_seen_at, so it becomes eligible here once the window passes - the exemption delays that, it does not
    // prevent it.
    if (isAtsJob(job) && job.last_seen_at && job.last_seen_at >= ctx.unseenCutoff) {
      preservedByBoard = true;
    } else {
      return { expire: true, reason: `expires_at (${job.expires_at}) < now`, preserved: false };
    }
  }
  // 2. Unseen for unseenExpiryDays (vanished from source / board)
  if (!ctx.skipUnseenCheck && job.last_seen_at && job.last_seen_at < ctx.unseenCutoff) {
    return { expire: true, reason: `last_seen_at (${job.last_seen_at}) < ${ctx.unseenCutoff} (${ctx.unseenExpiryDays}d unseen)`, preserved: false };
  }
  // 3. posted_at older than maxPostedDays, and inside the usable window
  if (job.posted_at && job.posted_at < ctx.postedCutoff && ctx.isUsablePostedAt(job.posted_at, ctx.usablePostedFloor)) {
    // Open ATS board job protection: a job seen recently on the employer's board is an active opening the employer
    // chose to keep live. NOT gated on skipUnseenCheck - that gate is what let a dispatched run expire live jobs.
    if (isAtsJob(job) && job.last_seen_at && job.last_seen_at >= ctx.unseenCutoff) {
      return { expire: false, reason: `Active open board job (last seen ${job.last_seen_at} >= cutoff; employer still listing role)`, preserved: true };
    }
    return { expire: true, reason: `posted_at (${job.posted_at}) < ${ctx.postedCutoff} (${ctx.maxPostedDays}d max age)`, preserved: false };
  }
  if (preservedByBoard) {
    return {
      expire: false,
      reason: `Active open board job (expires_at ${job.expires_at} passed, but last seen ${job.last_seen_at} >= cutoff; employer still listing role)`,
      preserved: true,
    };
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
    drainMaxRows = DRAIN_MAX_ROWS,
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
  let permanentlyDeleted = 0;

  // Find active jobs that meet expiration criteria
  let expiredJobs: any[] | null = null;
  let selectExpiredError: any = null;

  // posted_at only counts inside the usable window. A placeholder date must not enter the candidate set at
  // all, or it comes back on every run: preserved forever for a live board job, or expired on a date that
  // is not a date for a direct source.
  const postedClause = `and(posted_at.lt.${postedCutoff},posted_at.gte.${usablePostedFloor})`;
  const orFilter = skipUnseenCheck
    ? `expires_at.lt.${nowIso},${postedClause}`
    : `expires_at.lt.${nowIso},last_seen_at.lt.${unseenCutoff},${postedClause}`;

  // One order for both paths: (posted_at, id) ascending, nulls last, so the cursor below is a position in a total
  // order rather than an offset into a result set that the update itself keeps changing. The cursor is why the read
  // moves: the open-board exemption preserves about 92% of the candidate set, so an offset read returns to the same
  // preserved rows at the top of the set on every run, while a cursor makes a preserved row cost its slot once.
  //
  // Both paths are bounded by ROWS, not pages, and a read that stops at its bound says so: the dry run's number is
  // the one a reader decides on, so it must never look complete when it was cut short (the corpus held 287,753
  // active rows past the 45-day rule on 15 Dec 2026, which is why a 1,000-row read could never catch up).
  const expirySelect = () =>
    supabase
      .from('jobs')
      .select('id, title, company, source, source_type, last_seen_at, posted_at, expires_at')
      .eq('is_active', true)
      .or(orFilter)
      .order('posted_at', { ascending: true, nullsFirst: false })
      .order('id', { ascending: true });
  const expiryBound = dryRun ? drainMaxRows : MAX_EXPIRY_ROWS_PER_RUN;
  const expiryDrain = await readExpiryCandidates(expirySelect, { pageSize: EXPIRY_PAGE_SIZE, maxRows: expiryBound });
  const res = { data: expiryDrain.rows, error: expiryDrain.error };
  // A read that stopped at its bound is not a complete answer. The dry run is the number a reader decides on, so
  // it says so in the log and carries the flag out; a live run's bound is a per-run budget and says so too.
  const expiryTruncated = expiryDrain.truncated;
  if (expiryTruncated) {
    console.warn(
      `   ⚠️ [Cleanup] Read stopped at the ${expiryBound.toLocaleString()}-row bound; the set may be larger. ` +
        `The count below is a floor, not the whole backlog.`
    );
  }
  console.log(
    `   - [Cleanup] Expiry read: ${res.data.length} candidate row(s) over ${expiryDrain.pagesRead} page(s)` +
      (expiryDrain.reachedEnd ? ', reached the end of the set' : `, stopped at the ${expiryBound.toLocaleString()}-row bound`)
  );

  if (res.error && res.error.message.includes('does not exist')) {
    console.warn(`   ⚠️ [Cleanup] Notice: 'is_active' or 'posted_at' column not yet migrated. Falling back to status='active'.`);
    if (skipUnseenCheck) {
      console.log(`   ✨ [Cleanup] Unseen check skipped under destructive safety.`);
      expiredJobs = [];
      selectExpiredError = null;
    } else {
      const fallbackRes = await supabase
        .from('jobs')
        .select('id, title, company, source, source_type, last_seen_at')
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
  // What ONE run would actually act on, and what a dry run must therefore report (main, 19 Dec). The dry run reads up
  // to drainMaxRows candidates while a real run stops at MAX_EXPIRY_ROWS_PER_RUN, so below the real bound the two
  // agree and above it the dry run reports a number no single run will ever act on - the reader decides on that number.
  // The candidate read is ordered (posted_at, id), so the first MAX_EXPIRY_ROWS_PER_RUN candidates here are exactly the
  // rows a real run would read; the acceptance test pins that the two sets are identical, not merely the same size.
  const firstPassCandidates = dryRun ? Math.min(expiredJobs?.length ?? 0, MAX_EXPIRY_ROWS_PER_RUN) : 0;
  const firstPassExpireIds: string[] = [];

  if (selectExpiredError) {
    console.error(`❌ [Cleanup] Failed to query expired jobs:`, selectExpiredError.message);
    failures.push({ stage: "select-expired", message: selectExpiredError.message });
  } else if (expiredJobs && expiredJobs.length > 0) {
    for (const [index, job] of expiredJobs.entries()) {
      // One decision, in one place, exported so the rule can be tested without a database: see decideExpiry.
      const decision = decideExpiry(job, {
        nowIso, unseenCutoff, postedCutoff, usablePostedFloor, skipUnseenCheck, unseenExpiryDays, maxPostedDays, isUsablePostedAt,
      });
      if (decision.preserved) {
        preservedBoardJobs.push({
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

    if (preservedBoardJobs.length > 0) {
      console.log(`\n🛡️ [Cleanup] Protected ${preservedBoardJobs.length} open board jobs from 45-day posted_at expiration:`);
      for (const p of preservedBoardJobs) {
        console.log(`   - [PRESERVED] "${p.title}" at ${p.company} (${p.source}) | posted: ${p.posted_at} | last_seen: ${p.last_seen_at}`);
      }
    }

    if (jobsToExpire.length > 0) {
      if (dryRun) {
        // A dry run is a decision aid, so it reports the whole set by source and rule rather than 1,000 lines of
        // individual jobs. The active count falls by this much when cleanup is re-enabled, and that fall is the
        // correct outcome: these are postings the sources have rotated past.
        const summary = summariseExpiry(jobsToExpire);
        const totals = summary.reduce((acc, row) => ({
          rows: acc.rows + row.rows, unseen: acc.unseen + row.unseen, maxAge: acc.maxAge + row.maxAge, expiresAt: acc.expiresAt + row.expiresAt,
        }), { rows: 0, unseen: 0, maxAge: 0, expiresAt: 0 });
        // The preserved count is printed beside the expiring one on purpose. A run that keeps 252,730 open board jobs
        // should say so: on 18 Dec the dry run reported 322,286 expiring and never mentioned the class it was not
        // protecting, so the number read as "this much is dead" when most of it was alive.
        console.log(`\n📋 [Cleanup] DRY RUN: would expire ${totals.rows} active jobs across ${summary.length} sources - ${totals.unseen} unseen beyond ${unseenExpiryDays} days, ${totals.maxAge} past the ${maxPostedDays}-day max age, ${totals.expiresAt} past expires_at. Preserved ${preservedBoardJobs.length} open board job(s) the 45-day rule would otherwise have expired.`);
        console.log(`   ${'source'.padEnd(28)} ${'rows'.padStart(7)} ${'unseen'.padStart(8)} ${'max-age'.padStart(8)} ${'expires'.padStart(8)}`);
        for (const row of summary.slice(0, 40)) {
          console.log(`   ${row.source.slice(0, 28).padEnd(28)} ${String(row.rows).padStart(7)} ${String(row.unseen).padStart(8)} ${String(row.maxAge).padStart(8)} ${String(row.expiresAt).padStart(8)}`);
        }
        if (summary.length > 40) console.log(`   ... ${summary.length - 40} more sources`);
        console.log('   The active count falls by this much when cleanup is re-enabled. These are postings the sources have rotated past; expiring them is correct, not a regression.');
        // The number a reader decides on has to be the number a run would produce. Above the real run's bound the two
        // are different questions, and saying so is the whole point of this line: "would expire 40,000" over a
        // 10,000-row per-run bound reads as one night's work and is not.
        console.log(
          `   One run would act on ${firstPassExpireIds.length} of them: the first ${firstPassCandidates.toLocaleString()} candidate(s) in (posted_at, id) order, ` +
            `which is what a live run reads (its bound is ${MAX_EXPIRY_ROWS_PER_RUN.toLocaleString()} rows, this dry run read up to ${expiryBound.toLocaleString()}).` +
            (expiryTruncated ? ' The backlog above is a floor, not the whole set.' : ''),
        );
      } else {
        console.log(`\n📋 [Cleanup] Listing ${jobsToExpire.length} active jobs to be deactivated/expired:`);
        for (const j of jobsToExpire) {
          console.log(`   - [EXPIRE] "${j.title}" at ${j.company} (${j.source}) | reason: ${j.expiration_reason}`);
        }
      }

      markedExpired = jobsToExpire.length;

      if (!dryRun) {
        const idsToExpire = jobsToExpire.map((j) => j.id);
        const chunkSize = 200;
        for (let i = 0; i < idsToExpire.length; i += chunkSize) {
          const chunk = idsToExpire.slice(i, i + chunkSize);
          const updatePayload: Record<string, any> = { status: 'expired' };
          if (!res.error) updatePayload.is_active = false;

          const { error: updateError } = await supabase
            .from('jobs')
            .update(updatePayload)
            .in('id', chunk);

          if (updateError) {
            console.error(`❌ [Cleanup] Failed marking batch inactive:`, updateError.message);
            failures.push({ stage: "mark-inactive", message: updateError.message });
          }
        }
        console.log(`   ✅ Marked ${markedExpired} jobs as is_active = false / expired.`);
      } else {
        console.log(`   [DRY RUN] Would mark ${markedExpired} jobs as is_active = false.`);
      }
    } else {
      console.log(`   ✨ No active jobs found matching expiration criteria.`);
    }
  } else {
    console.log(`   ✨ No active jobs found matching expiration criteria.`);
  }

  // Find inactive jobs eligible for permanent deletion
  let purgeJobs: any[] | null = null;
  let selectPurgeError: any = null;

  // Ordered for the same reason as the expiry read: the dry run pages this one, and a page boundary over an
  // unordered result is not a page boundary.
  const purgeSelect = () =>
    supabase
      .from('jobs')
      .select('id, title, company, source, last_seen_at, status')
      .or(`is_active.eq.false,status.eq.expired`)
      .lt('last_seen_at', deleteCutoff)
      .order('id', { ascending: true });
  const purgeDrain = dryRun
    ? await drainPages<any>((from, to) => purgeSelect().range(from, to), 1000, drainMaxRows)
    : null;
  const purgeRes = purgeDrain
    ? { data: purgeDrain.rows, error: purgeDrain.error }
    : await purgeSelect().limit(1000);
  if (purgeDrain?.truncated) {
    console.warn(`   ⚠️ [Cleanup] Purge read stopped at the ${drainMaxRows.toLocaleString()}-row bound; the set may be larger.`);
  }

  if (purgeRes.error && purgeRes.error.message.includes('does not exist')) {
    const fallbackPurge = await supabase
      .from('jobs')
      .select('id, title, company, source, last_seen_at, status')
      .eq('status', 'expired')
      .lt('last_seen_at', deleteCutoff)
      .limit(1000);
    purgeJobs = fallbackPurge.data;
    selectPurgeError = fallbackPurge.error;
  } else {
    purgeJobs = purgeRes.data;
    selectPurgeError = purgeRes.error;
  }

  if (selectPurgeError) {
    console.error(`❌ [Cleanup] Failed to query purge candidates:`, selectPurgeError.message);
    failures.push({ stage: "select-purge", message: selectPurgeError.message });
  } else if (purgeJobs && purgeJobs.length > 0) {
    permanentlyDeleted = purgeJobs.length;
    console.log(`\n🗑️ [Cleanup] Listing ${permanentlyDeleted} inactive/expired jobs eligible for permanent deletion (unseen > ${permanentDeleteDays}d):`);
    for (const p of purgeJobs) {
      console.log(`   - [PURGE] "${p.title || p.id}" at ${p.company || 'Unknown'} (${p.source || 'N/A'}) | status: ${p.status} | last_seen: ${p.last_seen_at}`);
    }

    if (!dryRun) {
      const idsToPurge = purgeJobs.map((j) => j.id);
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
    } else {
      console.log(`   [DRY RUN] Would permanently delete ${permanentlyDeleted} records.`);
    }
  } else {
    console.log(`   ✨ No old inactive jobs need permanent purging.`);
  }

  return {
    markedExpired,
    permanentlyDeleted,
    preservedBoardJobs: preservedBoardJobs.length,
    failures,
    ...(expiryTruncated ? { truncated: true, truncationBound: expiryBound } : {}),
    // A dry run's answer to "what would one run do", in the order a run would act on it. The acceptance test compares
    // these ids with the ids a real run expires over the same corpus; they must be identical, not just equal in count.
    ...(dryRun ? { dryRunFirstPass: { candidates: firstPassCandidates, expireIds: firstPassExpireIds } } : {}),
  };
}
