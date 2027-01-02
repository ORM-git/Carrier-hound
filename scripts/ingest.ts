import { LruCache } from "../src/lib/cache/lru";
import { deadlockRetryDelayMs, isDeadlockError } from '../src/lib/jobs/deadlock';
import { DEAD_LINK_BUCKET, INGEST_SWEEP_BUCKET } from '../src/lib/jobs/expiryReason';
import {
  BOARD_SELF_HEAL_FLAG,
  carryForward,
  decideBoard,
  loadSelfHealConfig,
  nextRecord,
  readBoardHistory,
  retryWithBackoff,
  selfHealEnabled,
  type BoardRecord,
} from '../src/lib/ingest/boardSelfHeal';
import { buildRunCoverage, cycleShardCount, readCycleProgress, type ShardSource } from '../src/lib/observability/sourceHealth';
import { fillMissingCategories, CATEGORY_FILL_DEFAULT_LIMIT } from './utils/categoryFill';
import { findOwnedApplyUrls } from './utils/ownedApplyUrls';
import { jobsWrite, jobsWriteGate, jobsWriteScope } from './utils/jobsWriteGate';
import { UnreadableBodyError } from './utils/polite-fetch';
import { detailReuseWindowMs } from './utils/ingestWindows';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { getAdapter } from './adapters';
import { isStubDescription } from './adapters/descriptionFetch';
import { drainIdentifierTitleRejects, isIdentifierTitle, noteIdentifierTitleReject } from '../src/lib/ingest/identifierTitle';
import { analyzeWork, refreshPlannerStats, shouldAnalyzeAfterIngest } from './lib/analyze-gate';
import { countSourcesFetched, countSourcesWritten } from './lib/ingestCoverage';
import { buildDescriptionSectionModel, persistedSectionsForStorage, contractVersion as DESCRIPTION_SECTIONS_VERSION } from '../src/lib/jobs/descriptionSectionPersistence';
import type { FetchContext, KnownJob } from './adapters/types';

function isBuiltEvidence(value: SourceRunEvidenceInput | FetchEvidence): value is FetchEvidence {
  return typeof (value as FetchEvidence).completeness === 'object' && (value as FetchEvidence).completeness !== null;
}

/** Row 78: evidence persistence is best-effort and can never break or hang ingestion. */
let fetchEvidenceDisabled = false;
/** Set when the cross-lane claim call degraded, so the run's own row cannot read as clean. */
let claimsDegradedNote: string | null = null;
const FETCH_EVIDENCE_RPC_TIMEOUT_MS = 10_000;
/**
 * Accepts the evidence object already built (26 Dec 2026): the disappearance guard reads the SAME object's
 * completeness, so the verdict that decides a close and the verdict the row records cannot drift. A plain input is
 * still accepted for the failure path, which closes nothing.
 */
export async function recordSourceEvidence(supabase: SupabaseClient, input: SourceRunEvidenceInput | FetchEvidence): Promise<void> {
  if (fetchEvidenceDisabled) return;
  try {
    const evidence = isBuiltEvidence(input) ? input : buildSourceRunEvidence(input);
    let rpcTimer: ReturnType<typeof setTimeout> | undefined;
    let persisted: PersistResult;
    try {
      persisted = await Promise.race([
        persistFetchEvidence(supabase, evidence),
        new Promise<PersistResult>((resolve) => {
          rpcTimer = setTimeout(
            () => resolve({ ok: false as const, error: `evidence rpc timed out after ${FETCH_EVIDENCE_RPC_TIMEOUT_MS}ms` }),
            FETCH_EVIDENCE_RPC_TIMEOUT_MS
          );
        }),
      ]);
    } finally {
      if (rpcTimer !== undefined) clearTimeout(rpcTimer); // never hold process exit open for the timeout
    }
    if (!persisted.ok) {
      recordDegradation('fetch evidence', persisted.error);
      if (/does not exist|PGRST202|42883|function not found/i.test(persisted.error)) {
        fetchEvidenceDisabled = true;
        console.warn('   [Fetch Evidence] record_job_fetch_evidence missing on this database; evidence persistence disabled for the rest of this run');
      }
    }
  } catch (e) {
    recordDegradation('fetch evidence', e);
  }
}

import { rowSkillsForIngest } from '@/lib/ingest/rowSkills';
import { deriveJobCity, JOB_CITY_COLUMNS, JOB_CITY_FLAG } from '@/lib/jobs/jobCity';
import { expiresAtForFetch } from '@/lib/ingest/jobExpiry';
import { deriveScoringInputs, needsScoringInputsDerivation, readScoringInputs, saysNothing, scoringInputsForIngestRow, scoringInputsForLateBody, bodyGrewMaterially } from '../src/lib/jobs/scoringInputs';
import { descriptionCharsField } from '../src/lib/jobs/descriptionRead';
import { countDescriptionResults, DESCRIPTION_FETCH_RESULT_COLUMN, writeDescriptionFetchResults } from './utils/descriptionFetchResult';
import { shouldReplaceStoredBody, chunkStoredBodyIds } from '../src/lib/ingest/descriptionWrite';

import { buildSourceRunEvidence, classifyFetchError, type SourceRunEvidenceInput } from '@/lib/ingestion/sourceRunEvidence';
import type { Completeness, FetchEvidence } from '@/lib/ingestion/fetchEvidence';
import { FAILED_READ_REASONS } from '@/lib/ingestion/fetchEvidence';
import { cursorPagesFromEnv, loadBoardCursor, nextCursorRow, planCursorVisit, saveBoardCursor, type BoardCursorRow } from '../src/lib/ingestion/boardCursor';
import { closeAllowedByVerdict, verdictReason } from '@/lib/ingestion/expiryGate';
import { isTestPostingTitle } from '@/lib/ingest/testPostingTitle';
import { buildRunOrder, partitionSources, rotationPhase } from '../src/lib/ingestion/sourceRotation';
import { persistFetchEvidence, type PersistResult } from '@/lib/ingestion/persistFetchEvidence';
import { loadPausedSources, partitionPaused } from '../src/lib/admin/sourceControls';
import { runtimeFlagOn } from "../src/lib/flags/flagOverrides";
import { isFlagEnabled } from '../src/lib/flags/flags';
import { GroqKeyPool } from '../src/lib/ai/groqKeyPool';
import {
  INGEST_AI_ENRICHMENT_FLAG,
  createAiEnrichmentRunner,
  describeAiEnrichment,
  type AiEnrichmentRunner,
} from '../src/lib/ingest/aiEnrichment';
import { cleanupExitCode, runJobCleanup, shouldPerformUnseenCleanup } from './cleanup';
import {
  BoardSeenStampedBoard,
  IngestionRunSummary,
  NormalizedJob,
  SourceConfig,
  SourceStats,
} from './types';
import {
  normalizeDate,
  detectCategory,
  detectCompanyCategory,
  detectRoleCategory,
  extractTopKeywords,
  computeDedupeHash,
  getSourcePriority,
  CATEGORY_MODEL_VERSION,
  seniorityForWrite,
} from './utils/sanitizer';
import { extendedExpiresAt } from './utils/expiresAt';
import { dropFeedJobsAlreadyCoveredByAts } from './utils/crossSourceDedupe';
import { assertCanonicalSourceIds, buildSourceId, RequisitionTracker } from '../src/lib/jobs/highVolumeEnrichment';
import { claimSources, releaseSources, sourceClaimsEnabled, recordClaimsDegraded } from './ingest/sourceClaims';
import {
  boardCompanySlug,
  isEmployerAtsSourceType,
  isEmployerBoardSourceType,
  stripBoardTypeSuffix,
} from '../src/lib/jobs/atsSourceTypes';
import { writeJobLocations } from './utils/jobLocationsWrite';
import { findExistingJobs, probeJobsColumn, type ExistingJobRef } from './utils/canonicalJobWrite';
import { keepStoredCountryCode } from './utils/storedCountryCode';
import { comparableJobColumns, diffJobFields, isRowLive, isUnstatedPayloadValue } from './utils/jobContentFingerprint';
import { clampPostingDate, postingDateNotAfter, POSTING_DATE_LOOKUP_COLUMNS } from './utils/postingDate';
import { enqueueCompanyLogos } from '../src/lib/companies/logoQueue';
import { ingestNormalizationColumns, educationLanguageIngestColumns } from '../src/lib/jobs/ingestNormalization';
import { employerIdentityIngestColumns } from '../src/lib/companies/employerIdentityIngest';
import { seniorityExperienceIngestColumns } from '../src/lib/jobs/seniorityExperience';
import { remoteTimezoneIngestColumns } from '../src/lib/jobs/remoteTimezoneConstraint';
import { remoteEligibilityDecision } from '../src/lib/jobs/remoteEligibilityDecision';
import { normalizeDateWithProvenance } from '../src/lib/jobs/dateProvenance';
import { WORK_AUTH_REQUIREMENTS_FLAG, workAuthorizationIngestColumns } from '../src/lib/jobs/workAuthorizationRequirements';
import { applicantCountIngestColumns, applicantKeysUniform } from '../src/lib/jobs/applicantCountIngest';
import { orderSalaryRange } from '../src/lib/jobs/salaryRangeOrder';
import { resolveCurrency } from '../src/lib/jobs/currencyClaim';
import { SUPPLEMENTAL_FLAG, supplementalIngestColumns } from '../src/lib/jobs/supplementalJobFieldsWire';
import { OCCUPATION_FLAG, occupationIngestColumns } from '../src/lib/jobs/occupationClassifier';
import { titleWinsCategory } from './utils/categoryPrecedence';
import { rawSnapshotConfig } from '../src/lib/ingestion/rawSourceSnapshot';
import { createRawCapture, emptySnapshotTotals, withRawCapture, writeCapturedSnapshots } from './utils/rawSnapshotCapture';
import { startCronHeartbeat, type CronHeartbeat } from './lib/cron-heartbeat';

// ISO alpha-2 -> display name for the legacy `country` text column (kept in sync with country_code)
const COUNTRY_NAMES: Record<string, string> = {
  US: 'United States', IN: 'India', GB: 'United Kingdom', CA: 'Canada', DE: 'Germany',
  SG: 'Singapore', AU: 'Australia', FR: 'France', NL: 'Netherlands', IE: 'Ireland',
  JP: 'Japan', BR: 'Brazil', CH: 'Switzerland', SE: 'Sweden', ES: 'Spain', IT: 'Italy',
  PL: 'Poland', MX: 'Mexico', IL: 'Israel', AE: 'United Arab Emirates', AT: 'Austria',
  DK: 'Denmark', NO: 'Norway', FI: 'Finland', NZ: 'New Zealand', PT: 'Portugal', PH: 'Philippines',
};

// Load environment variables
dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envLocalPath = path.resolve(__dirname, '../.env.local');
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: true });
}

// CLI argument parsing
const args = process.argv.slice(2);
const isDryRun = args.includes('--dry') || args.includes('-d');

/**
 * Ingest-side AI enrichment (category only). One runner per process, built after dotenv has run.
 *
 * Built even when the flag is off, because the run summary must state the rules-only share either way: an
 * "off" run says every row came from the rules rather than staying silent about coverage. Nothing in this
 * path can fail a source or a run - the pool's own errors end the pass, they do not raise.
 */
let aiEnrichmentRunner: AiEnrichmentRunner | null = null;
function aiNumber(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
}
function getAiEnrichmentRunner(): AiEnrichmentRunner {
  if (aiEnrichmentRunner) return aiEnrichmentRunner;
  let enabled = false;
  try {
    enabled = isFlagEnabled(INGEST_AI_ENRICHMENT_FLAG);
  } catch {
    enabled = false; // unknown flag definition is an off switch, never a crash at ingest start
  }
  aiEnrichmentRunner = createAiEnrichmentRunner({
    enabled,
    pool: enabled ? GroqKeyPool.fromEnv(process.env) : null,
    model: process.env.INGEST_AI_MODEL || undefined,
    maxRows: aiNumber(process.env.INGEST_AI_MAX_ROWS, 200),
    budgetMs: aiNumber(process.env.INGEST_AI_BUDGET_MS, 120_000),
  });
  return aiEnrichmentRunner;
}
const isCleanupOnly = args.includes('--cleanup-only');
const isSkipCleanup = args.includes('--skip-cleanup');
const isSeedRun = args.includes('--seed') || args.includes('-s');
const isScheduledRun = args.includes('--scheduled');

const configArgIdx = args.findIndex((a) => a === '--config' || a === '-c');
const configCustom = configArgIdx !== -1 && args[configArgIdx + 1] ? args[configArgIdx + 1] : null;

// One employer's own ATS board. The list lives in src/lib/jobs/atsSourceTypes.ts so ingest,
// source priority and the board health path cannot drift apart.
function isAtsSource(type: string): boolean {
  return isEmployerAtsSourceType(type);
}

const capArgIdx = args.findIndex((a) => a === '--cap');
const MAX_RUN_JOBS = capArgIdx !== -1 && args[capArgIdx + 1] ? parseInt(args[capArgIdx + 1], 10) : 50000;

/**
 * Jobs per source, measured 12 Dec 2026 from the twelve shards' own logs: the heaviest shard fetched 55,281 jobs for
 * 1,669 sources (33.1 per source), and the two shards that finished their slice fetched 49,341 and 48,528.
 *
 * It is here, not in a config, because it is the number the run cap is derived from: a cap below a shard's own size
 * does not pace the work, it truncates the work list, and because the slice order comes from a fixed config file the
 * truncated tail is never fetched in any later cycle. Four shards measured under the 15,000 cap left 4,269 sources -
 * 4,057 of them holding live jobs, 143,243 active jobs - outside every run.
 */
export const JOBS_PER_SOURCE_MEASURED = 33.1;

/** Headroom for a day when more postings are live than on the day it was measured. */
export const SLOW_DAY_HEADROOM = 1.2;

/**
 * The cap ingest.yml passes when nobody asked for a specific one. A cap equal to this is the workflow's own bound, not
 * an operator's, so it is the one the derived floor is allowed to raise. Change it here if the workflow changes it: the
 * failure mode of a stale value is a cap that is no longer raised, which is the safe direction and is logged.
 */
export const WORKFLOW_DEFAULT_RUN_CAP = 15000;

export interface RunJobCapOptions {
  /** True when the command line carried --cap at all. */
  capArgPresent?: boolean;
  workflowDefaultCap?: number;
}

/**
 * The cap this run needs to finish its slice.
 *
 * A human asking for 300 rows gets 300 rows: an explicit `--cap` is left exactly as given, and the caller says in one
 * line that it will cut the tail. The derived floor exists for the scheduled fire, whose cap is the workflow's own
 * default and which is the run that has to cover a whole shard, so it applies only when the run is sharded and the cap
 * was either absent or the workflow's own value.
 */
export function effectiveRunJobCap(
  configured: number,
  sliceSize: number | null | undefined,
  options: RunJobCapOptions = {}
): number {
  if (!sliceSize || !Number.isFinite(sliceSize) || sliceSize <= 0) return configured;
  const workflowDefault = options.workflowDefaultCap ?? WORKFLOW_DEFAULT_RUN_CAP;
  const operatorChoseThis = options.capArgPresent === true && configured !== workflowDefault;
  if (operatorChoseThis) return configured;
  return Math.max(configured, Math.ceil(sliceSize * JOBS_PER_SOURCE_MEASURED * SLOW_DAY_HEADROOM));
}

/**
 * Where a slice resumes, from the last source id a previous visit attempted. Ids, not counts: the slice is positional,
 * so a config insert above the old index shifts every source after it and a stored count would skip sources that were
 * never fetched. A source that is no longer in today's slice means start at the top rather than guess.
 */
export function resumeIndexFromCursor(sliceIds: readonly string[], lastSourceId: string | null | undefined): number {
  if (!lastSourceId) return 0;
  const at = sliceIds.indexOf(lastSourceId);
  return at >= 0 ? at + 1 : 0;
}

/**
 * What the next visit will actually do, in words (29 Dec 2026).
 *
 * With the visit order on there is no positional resume at all: the slice is ordered longest-wait-first, so the
 * sources a cut run did not reach keep their older last-attempt stamp and sort ahead of everything it did reach.
 * The record still carries `next_index: 0`, and a Coverage line that reads "next visit resumes at 0" makes that look
 * like a cursor reset that strands sources for a turn. It was read that way on 29 Dec 2026 by a reader with the
 * eight-run table in front of him, who then asked for a resume mechanism that already existed. The line names the
 * mode instead, so the next reader does not have to read this file to find out.
 */
export function coverageResumeClause(order: 'visit_age' | 'config' | undefined, nextIndex: number): string {
  return order === 'visit_age'
    ? 'next visit ordered longest-wait-first, no positional resume'
    : `next visit resumes at ${nextIndex}`;
}

/**
 * Where a slice resumes: the index just after the last source this run actually attempted, so a cut run continues
 * instead of starting over. Returns 0 when every source in the slice was attempted.
 */
export function resumeIndexForSlice(sliceIds: readonly string[], attemptedIds: readonly string[]): number {
  const attempted = new Set(attemptedIds);
  let last = -1;
  sliceIds.forEach((id, i) => {
    if (attempted.has(id)) last = i;
  });
  return last + 1;
}

/**
 * Visit order (13 Dec 2026).
 *
 * The slice a shard walks came from a fixed config file and the deadline cuts its tail, so a source appended to the
 * config waited behind everything wired before it. Measured on 13 Dec: 502 keka boards were appended in twelve hours,
 * sat at the tail of every shard's slice, and 467 of them had never been attempted in any recorded run - which reads
 * as "wired and dead" in the corpus while nothing was wrong with the board, the adapter or the ingest. The deadline is
 * not the fix (it buys about 12-18% of capacity against a schedule already running at 97% utilisation); the fix is to
 * stop walking the slice in config order. This orders each shard's slice never-attempted first, then longest wait
 * first, so a newly wired source is fetched at its shard's next fire and a cut run's leftovers are the next run's
 * head. No new table and no new write: ingest_runs.per_source_counts already records every source a run attempted.
 */
export const INGEST_VISIT_ORDER_FLAG = 'INGEST_VISIT_ORDER';

/** Unset means on. A starvation fix must not be disabled by an omitted variable; only an explicit off value turns it off. */
export function visitOrderEnabled(value: string | undefined | null): boolean {
  const normalised = (value ?? '').trim().toLowerCase();
  return !(normalised === 'off' || normalised === 'false' || normalised === '0');
}

/**
 * Board-seen (22 Dec 2026): one "seen" row per board instead of a stamp per unchanged job.
 *
 * The cost this removes: last_seen_at is indexed, so stamping it writes a new entry in every index on public.jobs
 * even when the job itself did not change. Measured on 21-22 Dec: 14,308 to 21,103 unchanged jobs stamped per run,
 * at about 77 ms each. A whole board's liveness is one fact, so one row per board carries it.
 *
 * The safety rule this flag cannot break: a board row may replace job stamps only after the visit read the WHOLE
 * board and expired the jobs it no longer lists. Every other outcome - an empty, partial or capped listing, a lost
 * guard, a failed read, a failed expiry, a failed board write - falls back to stamping the jobs exactly as today.
 * That is why the fallback is not an error path but the default one: the board row is the exception.
 *
 * Default off. INGEST_BOARD_SEEN must be exactly 'true'; an absent variable is off, because this changes what a
 * cleanup run sees and it is the owner's call when that starts.
 *
 * Two writers, one column (24 Dec 2026): this flag stops THIS writer stamping `last_seen_at` for a board it read
 * completely, but scripts/board-ingest.ts still stamps it directly on upsert. So once the flag is on the column is
 * frozen per writer, not globally, and a row last touched by board-ingest looks fresher than one last touched here.
 * Anything that reads `last_seen_at` as "when was this job last seen" should ask
 * src/lib/ingestion/boardSeenWindow.ts instead - `freshSighting` is that question, answered from board liveness first.
 */
export const INGEST_BOARD_SEEN_FLAG = 'INGEST_BOARD_SEEN';

/**
 * Bulk updates (22 Dec 2026): changed jobs written 25 to a call instead of one request each.
 *
 * Measured on the same three logs: about 449 ms per changed job, most of it waiting, against a target of 100 ms or
 * less. The rows are the same rows and the guard is the same guard; only the number of round trips changes.
 *
 * Default off, and it goes on AFTER board-seen has been measured on its own: two changes measured at once cannot
 * tell you which one moved the number.
 */
export const INGEST_BULK_UPDATES_FLAG = 'INGEST_BULK_UPDATES';

/**
 * One call per source (24 Dec): the stored body and the re-derived scoring_inputs ride in the bulk payload instead of
 * being written by two further requests. Off at merge, because it needs the function from
 * docs/proposed/20261224b_jobs_apply_updates_one_call.NOT_APPLIED.sql applied first - with this flag on and the old
 * function in place, the body and the re-derive would silently not be written. Staged on one source type, one fire,
 * then on.
 */
export const INGEST_ONE_CALL_FLAG = 'INGEST_ONE_CALL_UPDATES';

/** Rows per bulk update call. The spec's number, and the same 25 the one-by-one fallback re-walks on a failed call. */
export const BULK_UPDATE_CHUNK = 25;

/** A flag that is off unless the variable says exactly 'true'. Absent, empty and 'false' all mean off. */
export function ingestFlagOn(value: string | undefined | null): boolean {
  return (value ?? '').trim().toLowerCase() === 'true';
}

/** What the batch loop does with the unchanged ids it collected. */
export type UnchangedStampPlan = 'touch' | 'collect';

/**
 * The one decision that turns board-seen on for a source, in one place so a cell can drive it.
 *
 * 'collect' means: hold the ids and let the bookkeeping flush decide, once the whole board has been read. 'touch'
 * means: stamp them now, exactly as the run has always done. Anything the board row cannot honestly describe is
 * 'touch', which is why the conditions below are all positive ones.
 */
export function unchangedStampPlan(
  flagValue: string | undefined | null,
  ctx: { isAts: boolean; sourceId: string | null; hasBoardSeenTable: boolean }
): UnchangedStampPlan {
  if (!ingestFlagOn(flagValue)) return 'touch';
  if (!ctx.isAts) return 'touch';
  if (!ctx.sourceId) return 'touch';
  if (!ctx.hasBoardSeenTable) return 'touch';
  return 'collect';
}

/**
 * How many recent runs the visit-order pass reads (120, 22 Dec; was 36).
 *
 * The old window was three visits per shard, which is enough only if every source is served inside one cycle. It is not:
 * a fire visits one shard of twelve, so a full cycle is about twelve fires (~24 h) and the never-visited queue takes
 * several cycles to serve. At 36 runs the window covered about 72 hours, so a source visited three days ago read as
 * never-visited again. Measured on shard 11 on 21 Dec: of 561 never-visited sources, 401 (71%) had been visited before
 * the window and fallen out of it, and only 160 had never appeared in any run - so most of the "backlog" was the window
 * manufacturing it. At 120 runs the window is about ten days, longer than any source's realistic service time, and the
 * read grows from a measured 655 KB to roughly 2 MB per visit - one query per shard either way, not one per source.
 *
 * The durable fix is to record last-visited per shard instead of reconstructing it from run history; that is a schema
 * change and a decision for the owner, not something this constant can settle.
 */
export const VISIT_HISTORY_RUNS = 120;

/**
 * The most recent attempt time per source id, read from the runs' own per_source_counts.
 *
 * Keys are source ids and the value is the count that run wrote for that source; zeros are recorded too, so a source
 * that answered with nothing is still a source that was attempted. A source missing from the index has not been
 * attempted in the window.
 */
export function buildVisitIndex(rows: readonly any[]): Map<string, string> {
  const lastAttempt = new Map<string, string>();
  for (const row of rows) {
    const at = String(row?.started_at ?? row?.finished_at ?? '');
    const counts = row?.per_source_counts;
    if (!at || !counts || typeof counts !== 'object') continue;
    for (const key of Object.keys(counts)) {
      if (key === 'coverage' || key === 'ai_enrichment') continue;
      const previous = lastAttempt.get(key);
      if (!previous || at > previous) lastAttempt.set(key, at);
    }
  }
  return lastAttempt;
}

/**
 * Evidence-first visit index (24 Dec 2026): a fire that is cancelled writes no run row, so every source it read is
 * missing from `buildVisitIndex` and looks unvisited to the next fire. The evidence table survives cancellation - one
 * row per board fetch, written as the run goes - so the same facts are available from it, keyed `source:board`, which
 * is exactly `buildSourceId(type, target)`.
 *
 * This is the mapping from that key back to the config id the ordering uses. A source whose target cannot produce a key
 * is left out: the run-row index still covers it, and a throw here would cost the whole visit.
 */
export function evidenceKeyIndex(slice: readonly { id: string; type: string; target: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const source of slice) {
    try {
      out.set(buildSourceId(source.type, source.target), source.id);
    } catch {
      // An unusable type or target cannot be joined. Not fatal: the run-row index is unchanged and still applies.
    }
  }
  return out;
}

/**
 * Merge evidence rows into a visit index built from run rows.
 *
 * Only ever moves a source's last-seen time forward, so a run row and an evidence row that disagree cannot make a
 * source look older than either of them says. Returns how many sources the evidence added or moved, which is the
 * number that says whether the read earned its place in the run.
 */
export function mergeEvidenceVisits(
  lastVisited: Map<string, string>,
  evidence: readonly { source?: unknown; board?: unknown; created_at?: unknown }[],
  keyToId: ReadonlyMap<string, string>
): number {
  let merged = 0;
  for (const row of evidence) {
    const source = String(row?.source ?? '').toLowerCase();
    const board = String(row?.board ?? '').toLowerCase();
    const at = String(row?.created_at ?? '');
    if (!source || !board || !at) continue;
    const id = keyToId.get(`${source}:${board}`);
    if (!id) continue;
    const previous = lastVisited.get(id);
    if (previous && at <= previous) continue;
    lastVisited.set(id, at);
    merged++;
  }
  return merged;
}

/**
 * How far back the evidence read looks. Two days covers the fires that could have been cancelled since the newest run
 * row, without pulling a week of evidence for every board in the slice. It is a recency window for a recovery read,
 * not a coverage window.
 */
export const EVIDENCE_VISIT_WINDOW_HOURS = 48;

/**
 * What a never-visited source costs before it is visited, which is the number that decides how many of them one visit can
 * afford to promote.
 *
 * A source that has never been fetched has every one of its postings unseen, and the families that fetch a body per
 * posting (bamboohr, oracle, paylocity, smartrecruiters) pay for all of them in one visit. Measured 13 Dec 2026 on three
 * real bamboo boards at the pipeline's real 1 request/second pacing: 9 postings 9.0 s, 4 postings 4.0 s, 4 postings
 * 4.0 s, so 1 second per unseen posting. A board's detail pass stops at 60% of its per-source timeout
 * (descriptionFetch.detailBudget, 60 s default), which caps one board at 36 s.
 *
 * A never-visited keka or greenhouse board pays none of that: its postings arrive with their bodies in the list
 * response, so it costs about a list fetch. That asymmetry is why the cap below is a cost budget and not a source count.
 */
export const DETAIL_PASS_TYPES: ReadonlySet<string> = new Set(['bamboohr', 'oracle', 'paylocity', 'smartrecruiters']);
export const DETAIL_SECONDS_PER_POSTING = 1;
export const DETAIL_SECONDS_PER_BOARD_CAP = 36;
export const LIST_FETCH_SECONDS_PER_SOURCE = 1.5;

/**
 * How much of the 100-minute in-code deadline the never-visited block may take: 30 minutes.
 *
 * The block is there to stop a newly wired source waiting behind a whole slice, not to let it eat the visit. At the
 * worst case above this promotes about 54 detail-bearing boards (1,800 / 33 s) or about 1,200 boards that carry their
 * own bodies (1,800 / 1.5 s) in one visit, and the remaining 70 minutes walk the rest of the slice as before.
 */
export const NEVER_VISITED_BUDGET_SECONDS = 1_800;

/**
 * Whether this visit asked for the order and cannot apply it. A run log that cannot tell "ordered" from "order asked
 * for and not applied" is the same silent divergence that made 446 wired boards look dead, so the branch says so.
 */
export function visitOrderFallback(flagOn: boolean, historyRows: number): boolean {
  return flagOn && historyRows === 0;
}

/** Estimated seconds a never-visited source of this family costs before anything else in the slice is touched. */
export function estimateVisitCostSeconds(source: { type: string }): number {
  if (!DETAIL_PASS_TYPES.has(source.type)) return LIST_FETCH_SECONDS_PER_SOURCE;
  return Math.min(JOBS_PER_SOURCE_MEASURED * DETAIL_SECONDS_PER_POSTING, DETAIL_SECONDS_PER_BOARD_CAP);
}

/**
 * How many visits a never-visited source may be deferred before it is promoted whatever the budget says (22 Dec).
 *
 * "Deferred to a later rotation" was true only while the deferred set stayed smaller than the budget. Measured on shard
 * 11 across four visits: promoted 167, 125, 104, 104 against deferred 1,045, 438, 605, 907, so the set in front of a
 * source is far larger than the window that serves it and the rotation never reaches the back. Two deferrals is one
 * full cycle of waiting; on the third visit the source goes first regardless, which is a bound a growing queue cannot
 * defeat. It is deliberately not capped: the point is that the backlog drains, and it drains once.
 */
export const DEFERRALS_BEFORE_UNCONDITIONAL = 2;

/**
 * The level at which a visit is reported as over-deferring (1 Jan 2027).
 *
 * This used to TRUNCATE: ids past it lost their wait count and re-entered the queue at zero. That was a data loss, not
 * a bound. The queue is written oldest-wait-first, so the ids that fell past it were always the newest deferred - and on
 * a shard that defers more than this on every visit, the same sources were dropped every time and could never reach
 * DEFERRALS_BEFORE_UNCONDITIONAL, the one rule that makes a backlog drain. It starved exactly the sources on the
 * busiest shards.
 *
 * Every deferred id and its count is now recorded. The count is a small integer per source, so the row grows with the
 * deferred set instead: about 40 bytes an id, a few hundred KB on a bad visit against a ~1,716-source slice. The
 * number below is kept as the point where a visit says out loud that it deferred unusually much, and nothing truncates
 * on it. The ceiling that does fail loudly is the slice size itself (see promoteNeverVisited).
 */
export const DEFERRED_QUEUE_LIMIT = 1_500;

/**
 * Split the never-visited sources of a slice into the ones this visit promotes and the ones it defers.
 *
 * At least one is always promoted, so a slice can never stall on a budget smaller than a single board's cost. Order is
 * oldest-deferred first: a source that has waited two visits goes ahead of one that was deferred last visit, which goes
 * ahead of one that has never been deferred. A source deferred twice is promoted on the third visit whatever the budget
 * says (see DEFERRALS_BEFORE_UNCONDITIONAL) - without that, a deferred set larger than the budget keeps the same
 * sources at the front forever, which is the lottery this replaces, one level up.
 *
 * Within one wait count the cheaper board is served first (22 Dec). The budget is spent in seconds, so a queue whose
 * ties are broken by config position lets a run of detail-bearing boards eat the whole block and a cheap list-only
 * board behind them waits on their cost: measured on shard 11, 83 promotions against 307 deferred, which at 1.5 s each
 * would have been 124 seconds of a 1,800-second budget. Cost as the secondary key fits more sources into the same
 * block and cannot starve the expensive ones - they reach DEFERRALS_BEFORE_UNCONDITIONAL and go regardless. Config
 * order remains the last key, so the order stays total and stable.
 *
 * `carryOver` is the previous visit's queue for this shard: id -> how many visits it has been deferred.
 */
export function promoteNeverVisited<T extends { id: string; type: string }>(
  slice: readonly T[],
  lastVisited: ReadonlyMap<string, string>,
  budgetSeconds: number = NEVER_VISITED_BUDGET_SECONDS,
  carryOver: ReadonlyMap<string, number> = new Map()
): { promoted: T[]; deferred: T[]; seconds: number; queue: Array<{ id: string; deferred: number }> } {
  const promoted: T[] = [];
  const deferred: T[] = [];
  const queue: Array<{ id: string; deferred: number }> = [];
  const ordered = slice
    .map((source, index) => ({ source, index }))
    .filter(({ source }) => !lastVisited.has(source.id))
    .map((entry) => ({
      ...entry,
      waited: carryOver.get(entry.source.id) ?? 0,
      cost: estimateVisitCostSeconds(entry.source),
    }))
    // Oldest wait first, then the cheaper board, then config order. The wait is the fairness key and is never
    // overridden by cost; cost only decides among sources that have waited the same number of visits.
    .sort((a, b) => (b.waited - a.waited) || (a.cost - b.cost) || (a.index - b.index));
  let seconds = 0;
  for (const { source, waited, cost } of ordered) {
    const unconditional = waited >= DEFERRALS_BEFORE_UNCONDITIONAL;
    if (!unconditional && promoted.length > 0 && seconds + cost > budgetSeconds) {
      deferred.push(source);
      // Every deferred source keeps its count (1 Jan 2027). Truncating here was the starvation: see
      // DEFERRED_QUEUE_LIMIT.
      queue.push({ id: source.id, deferred: waited + 1 });
      continue;
    }
    seconds += cost;
    promoted.push(source);
  }
  // Loud, not silent. One entry per deferred source, so the queue cannot outgrow the slice unless a source was
  // deferred twice - a bug, and one a bound would hide rather than fix. Throwing fails the visit with a message
  // instead of writing a queue that cannot be true.
  if (queue.length > slice.length) {
    throw new Error(
      `[Visit Order] deferred queue holds ${queue.length} entries for a slice of ${slice.length}: a source was deferred more than once. Refusing to write a queue that cannot be true.`
    );
  }
  return { promoted, deferred, seconds, queue };
}

/**
 * The previous visit's deferral queue for one shard, read from the run rows this code already writes.
 *
 * A source's wait is measured in visits to its own shard, not in wall clock: the shard rotation is what decides when it
 * could have been served, so a count carried across the shard's own visits is the number that means something.
 */
export function deferredQueueFrom(rows: readonly any[], shardId: number | null): Map<string, number> {
  const waits = new Map<string, number>();
  if (shardId === null || !Number.isFinite(shardId)) return waits;
  const forShard = rows
    .map((row) => ({
      row,
      progress: row?.per_source_counts?.coverage?.shard_progress ?? null,
      shard: row?.per_source_counts?.coverage?.shard_id,
    }))
    .filter(({ progress, shard }) => progress && Number(shard) === shardId)
    .sort((a, b) => String(b.row?.finished_at ?? '').localeCompare(String(a.row?.finished_at ?? '')));
  const queue = forShard[0]?.progress?.deferred_queue;
  if (!Array.isArray(queue)) return waits;
  for (const entry of queue) {
    const id = entry?.id;
    const waited = Number(entry?.deferred);
    if (typeof id === 'string' && id.length > 0 && Number.isFinite(waited)) waits.set(id, waited);
  }
  return waits;
}

/**
 * Order one shard's slice: never attempted in the window first, then the longest wait first, config order breaking ties.
 * Returns a permutation - every source in, every source out, exactly once.
 */
export function orderSliceByVisitAge<T extends { id: string }>(
  slice: readonly T[],
  lastVisited: ReadonlyMap<string, string>
): T[] {
  return slice
    .map((source, index) => ({ source, index, at: lastVisited.get(source.id) ?? null }))
    .sort((a, b) => {
      if (a.at === null && b.at !== null) return -1;
      if (a.at !== null && b.at === null) return 1;
      if (a.at !== null && b.at !== null && a.at !== b.at) return a.at < b.at ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.source);
}

/**
 * Wall-clock ceiling for the source loop, in minutes. The job timeout is 120 minutes and the run still has to write
 * what it fetched, record coverage and clean up, so the default leaves 20 minutes for that. The deadline never
 * interrupts a source that has started: it only stops the next one from starting.
 */
const RUN_DEADLINE_MINUTES = (() => {
  const raw = Number.parseInt(process.env.INGEST_RUN_DEADLINE_MINUTES ?? '', 10);
  return Number.isFinite(raw) && raw > 0 ? raw : 100;
})();

/**
 * How long after the source deadline the watchdog writes the row, in minutes (22 Dec). The deadline only stops the
 * NEXT source from starting - a source already in flight is fetched, written and counted (see processSource) - so a run
 * that passes it is late, not hung. The job timeout is 120 minutes and the deadline is 100, so ten minutes past the
 * deadline is the last moment a write still lands before the process is killed, and it leaves a run that is only late
 * to record its own status first.
 */
const RUN_WATCHDOG_GRACE_MINUTES = (() => {
  const raw = Number.parseInt(process.env.INGEST_RUN_WATCHDOG_GRACE_MINUTES ?? '', 10);
  return Number.isFinite(raw) && raw >= 0 ? raw : 10;
})();

/**
 * Milliseconds until the watchdog fires, never negative: armed after its moment has passed, it fires at once rather
 * than never. Defined here once, so the timer and the cells cannot drift apart.
 */
export function runWatchdogDelayMs(deadlineAt: number, graceMinutes: number, now: number): number {
  return Math.max(0, deadlineAt + graceMinutes * 60_000 - now);
}

/**
 * When a row write says the run finished, and how long it took. An override wins (the watchdog writes at its own
 * instant); otherwise a value the summary already carries wins, which is what the fatal path relied on; otherwise now.
 * It returns values instead of setting them, so a write can never freeze the live summary at another writer's clock -
 * that is how a run that finished twenty minutes after the watchdog would still have recorded the watchdog's time.
 */
export function runRecordCompletion(
  summary: { completedAt?: string; durationSeconds?: number },
  override: RunRecordOverride | undefined,
  elapsedSeconds: () => number,
  now: () => string = () => new Date().toISOString()
): { completedAt: string; durationSeconds: number } {
  return {
    completedAt: override?.completedAt ?? summary.completedAt ?? now(),
    durationSeconds: override?.durationSeconds ?? summary.durationSeconds ?? elapsedSeconds(),
  };
}

/**
 * The note the watchdog leaves on the row, so a hung run reads differently from a thrown one. The source it names is
 * the last one started: the deadline never interrupts a source in flight, so a run past the watchdog moment is hung on
 * that source and on no other.
 */
export function runWatchdogNote(input: {
  graceMinutes: number;
  deadlineMinutes: number;
  lastSourceId: string | null;
}): string {
  return (
    `run watchdog: no completion ${input.graceMinutes} min after the ${input.deadlineMinutes}-minute source deadline; ` +
    `the source in flight (${input.lastSourceId ?? 'none started'}) did not return`
  );
}

/**
 * The note a run leaves when the watchdog fired and the run then recorded itself (27 Dec 2026).
 *
 * The watchdog's own note is written at the instant the grace expires, and "did not return" is the right claim for a
 * run that never records. A run that does record itself has an answer that note could not have: the source returned,
 * or it threw. Measured on 25 Dec: run `a4068ba3` wrote the watchdog note ten minutes past the deadline, then recorded
 * itself 48 s later with status `warning`, so the row said a source never returned beside a status saying the run
 * finished - and the error column is the only durable trace of the hang, so it has to say what happened rather than
 * what was true for a moment. The hang stays in the note; only the claim about the source is corrected.
 */
export function runWatchdogRecordNote(input: {
  firedAt: string;
  recordedAt: string;
  deadlineMinutes: number;
  sourceId: string | null;
  source?: { inserted?: number; updated?: number; error?: string | null } | null;
}): string {
  const firedMs = Date.parse(input.firedAt);
  const recordedMs = Date.parse(input.recordedAt);
  const elapsedSeconds =
    Number.isFinite(firedMs) && Number.isFinite(recordedMs) ? Math.max(0, Math.round((recordedMs - firedMs) / 1000)) : null;
  const later = elapsedSeconds === null ? ' later' : ` ${elapsedSeconds} s later`;
  const written = (input.source?.inserted ?? 0) + (input.source?.updated ?? 0);
  const outcome = !input.source
    ? 'was never counted'
    : input.source.error
      ? `threw "${String(input.source.error).slice(0, 160)}"`
      : written > 0
        ? `returned and wrote ${written} row(s)`
        : 'returned and wrote nothing';
  return (
    `run watchdog fired at ${input.firedAt}, a source still in flight past the ${input.deadlineMinutes}-minute source deadline; ` +
    `the run then recorded itself${later} and ${input.sourceId ?? 'the source in flight'} ${outcome}`
  );
}

const perSourceIdx = args.findIndex((a) => a === '--per-source');
const MAX_PER_SOURCE = perSourceIdx !== -1 && args[perSourceIdx + 1] ? parseInt(args[perSourceIdx + 1], 10) : null;

const limitIdx = args.findIndex((a) => a === '--limit' || a === '-l');
const MAX_SOURCES_LIMIT = limitIdx !== -1 && args[limitIdx + 1] ? parseInt(args[limitIdx + 1], 10) : null;

const offsetIdx = args.findIndex((a) => a === '--offset');
const OFFSET = offsetIdx !== -1 && args[offsetIdx + 1] ? parseInt(args[offsetIdx + 1], 10) : 0;

const sourceFilterIdx = args.findIndex((a) => a === '--source');
const sourceFilter = sourceFilterIdx !== -1 ? args[sourceFilterIdx + 1] : null;

// --cleanup-only means "clean the whole corpus"; --source means "this source only". A run that means both is a
// contradiction, and the cleanup path behind `if (isCleanupOnly)` runs with skipUnseenCheck true - so the pair would
// let the max-age and expires_at rules run corpus-wide from a run that looked at one source. That is 13 Dec through a
// second door, so the pair is refused rather than resolved silently in either direction.
if (isCleanupOnly && sourceFilter) {
  console.error(
    '❌ --cleanup-only and --source cannot be used together: --cleanup-only cleans the whole corpus, --source scopes a run to one source. Use one or the other.',
  );
  process.exit(2);
}

const concArgIdx = args.findIndex((a) => a === '--concurrency' || a === '-p');
const CONCURRENCY = concArgIdx !== -1 && args[concArgIdx + 1] ? parseInt(args[concArgIdx + 1], 10) : 4;

const shardArgIdx = args.findIndex((a) => a === '--shard');
const SHARD_INDEX = shardArgIdx !== -1 && args[shardArgIdx + 1] ? parseInt(args[shardArgIdx + 1], 10) : null;

const shardsArgIdx = args.findIndex((a) => a === '--shards' || a === '--total-shards');
const TOTAL_SHARDS = shardsArgIdx !== -1 && args[shardsArgIdx + 1] ? parseInt(args[shardsArgIdx + 1], 10) : null;

// Which path chose this fire's shard: the carry, a dispatch input, or the run-number rotation fallback. An
// unrecognised value is dropped rather than written, so a typo cannot become a fourth source in the record.
const shardSourceArgIdx = args.findIndex((a) => a === '--shard-source');
const SHARD_SOURCE: ShardSource | null = (() => {
  const raw = shardSourceArgIdx !== -1 ? args[shardSourceArgIdx + 1] : null;
  if (raw === null || raw === undefined) return null;
  if (raw === 'carry' || raw === 'dispatch' || raw === 'rotation-fallback') return raw;
  // Dropping a typo silently made the row indistinguishable from one written before the field existed, so the
  // difference between "no source recorded" and "a source was recorded and lost" disappeared. Say it out loud.
  console.warn(`::warning::ingest: unrecognised --shard-source ${JSON.stringify(raw)}; recording no shard_source (expected carry, dispatch or rotation-fallback).`);
  return null;
})();

// The shards this run was asked to cover. A light run covers a rotating pair of the full set, so it
// records a two-shard cycle instead of claiming all twelve and looking permanently incomplete.
const coveredShardsArgIdx = args.findIndex((a) => a === '--covered-shards');
const COVERED_SHARDS: number[] =
  coveredShardsArgIdx !== -1 && args[coveredShardsArgIdx + 1]
    ? args[coveredShardsArgIdx + 1]
        .split(',')
        .map((v) => parseInt(v.trim(), 10))
        .filter((v) => Number.isSafeInteger(v) && v >= 0)
    : [];

const cycleArgIdx = args.findIndex((a) => a === '--cycle-id' || a === '--cycle');
const CYCLE_ID = cycleArgIdx !== -1 && args[cycleArgIdx + 1] ? args[cycleArgIdx + 1] : (process.env.INGEST_CYCLE_ID || null);

const isShardedRun = SHARD_INDEX !== null || (TOTAL_SHARDS !== null && TOTAL_SHARDS > 1);

// Per-source timeout configuration (Audit Blocker B8)
// Absolute upper bound enforced in code; env vars, CLI flags and per-source overrides can never exceed it.
export const ABSOLUTE_MAX_SOURCE_TIMEOUT_MS = 300_000; // 5 minutes
const MIN_SOURCE_TIMEOUT_MS = 10_000;

/**
 * Parse a timeout in milliseconds. Returns null unless the value is a finite number > 0
 * (rejects NaN, Infinity, zero, negatives, empty and non-numeric strings). Result is
 * rounded up to a whole millisecond and never above ABSOLUTE_MAX_SOURCE_TIMEOUT_MS.
 */
export function parseTimeoutMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  if (typeof raw === 'string' && raw.trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(Math.ceil(n), ABSOLUTE_MAX_SOURCE_TIMEOUT_MS);
}

function timeoutFromEnvOrDefault(envName: string, fallbackMs: number): number {
  const raw = process.env[envName];
  if (raw === undefined || raw === '') return fallbackMs;
  const parsed = parseTimeoutMs(raw);
  if (parsed === null) {
    console.warn(`[ingest] Ignoring invalid ${envName}="${raw}" (need a finite number > 0); using ${fallbackMs}ms`);
    return fallbackMs;
  }
  return parsed;
}

const timeoutArgIdx = args.findIndex((a) => a === '--source-timeout' || a === '--timeout');
const timeoutMsArgIdx = args.findIndex((a) => a === '--source-timeout-ms');
const CLI_SOURCE_TIMEOUT_MS: number | null =
  timeoutMsArgIdx !== -1
    ? parseTimeoutMs(args[timeoutMsArgIdx + 1])
    : timeoutArgIdx !== -1
    ? parseTimeoutMs(Number(args[timeoutArgIdx + 1]) * 1000)
    : null;
if ((timeoutMsArgIdx !== -1 || timeoutArgIdx !== -1) && CLI_SOURCE_TIMEOUT_MS === null) {
  console.warn('[ingest] Ignoring invalid --source-timeout / --source-timeout-ms value (need a finite number > 0)');
}

export const MAX_SOURCE_TIMEOUT_CAP_MS = timeoutFromEnvOrDefault('INGEST_MAX_TIMEOUT_CAP_MS', 240_000); // 240s default cap, never above the absolute bound
export const DEFAULT_SOURCE_TIMEOUT_MS =
  CLI_SOURCE_TIMEOUT_MS ?? timeoutFromEnvOrDefault('INGEST_SOURCE_TIMEOUT_MS', 60_000); // default 60s
export const LARGE_BOARD_TIMEOUT_MS = timeoutFromEnvOrDefault('INGEST_LARGE_BOARD_TIMEOUT_MS', 180_000); // 180s (3m)

// Comprehensive list of high-volume / enterprise boards needing extended fetch timeouts
export const LARGE_BOARD_IDENTIFIERS = new Set([
  'doordash',
  'doordashusa',
  'doordashaustralia',
  'doordashcanada',
  'doordashhighvolume',
  'doordashindia',
  'doordashinternational',
  'doordashmexico',
  'elastic',
  'mongodb',
  'snowflake',
  'snowflakecomputing',
  'zscaler',
  'zscalerredcanary',
  'palantir',
  'stripe',
  'datadog',
  'canonical',
  'gitlab',
  'uber',
  'airbnb',
  'automattic',
  'cloudflare',
  'coinbase',
  'figma',
  'notion',
  'pinterest',
  'reddit',
  'spotify',
  'wayfair',
  'brex',
  'block',
  'square',
  'robinhood',
  'instacart',
  'ripple',
  'splunk',
]);

export function getSourceTimeoutMs(source: SourceConfig): number {
  const cap = Math.min(MAX_SOURCE_TIMEOUT_CAP_MS, ABSOLUTE_MAX_SOURCE_TIMEOUT_MS);

  // Per-source override: used only when it is a valid positive number; otherwise ignored.
  const override = parseTimeoutMs((source as any).timeoutMs);
  if (override !== null) {
    return Math.min(override, cap);
  }

  const targetLower = (source.target || '').toLowerCase().trim();
  const idLower = (source.id || '').toLowerCase().trim();
  const nameLower = (source.name || '').toLowerCase().trim();

  const isLarge =
    LARGE_BOARD_IDENTIFIERS.has(targetLower) ||
    Array.from(LARGE_BOARD_IDENTIFIERS).some(
      (slug) => idLower.includes(slug) || nameLower.includes(slug)
    );

  const timeout = isLarge ? LARGE_BOARD_TIMEOUT_MS : DEFAULT_SOURCE_TIMEOUT_MS;
  return Math.min(Math.max(timeout, MIN_SOURCE_TIMEOUT_MS), cap);
}

// Track schema capability flags dynamically
let hasCompaniesTable = false;
let hasHighVolumeCompanyColumns = false;
let hasJobDescriptionsTable = false;
// Row 26: job_descriptions.sections/sections_version (owner SQL 20261206d). Probed like every other
// capability; when absent the persisted-sections fields are simply not written.
let hasDescriptionSectionsColumn = false;
let hasIngestRunsTable = false;
let hasVerifiedColumn = false;
let hasHighVolumeJobColumns = false;
let hasCoverageColumn = false;
/** True when ingest_runs carries total_failed/total_warnings/blocked_boards (migration 20261221a). */
let hasRunSummaryColumns = false;
/**
 * True when ingest_runs carries completed_boards (migration 20261228c, 28 Dec 2026). Probed separately from the three
 * above on purpose: sharing one check would mean a database with the older migration loses all four, and the older
 * three are what the source-health gate already reads.
 */
let hasCompletedBoardsColumn = false;
/**
 * True when jobs carries expired_at and expiry_reason (migration 20261225c, 27 Dec 2026). Probed, not assumed: the
 * stamp rides in the same update that expires a row, so a database without the columns would reject the whole PATCH
 * and the board sweep would stop expiring anything at all - the opposite of what a stamp is for.
 */
let hasExpiryStampColumns = false;
// jobs.category_source / category_model_version: present in production since 14 Dec, probed like every other optional
// column so a deployment without them keeps writing.
let hasCategoryProvenanceColumns = false;
// Set once a run is far enough along to be recordable, so the process-level catch can still write a row
// for a run that throws. A run that throws used to write nothing at all, which is indistinguishable from
// a run that never started.
/** What a watchdog write overrides on the row. Absent fields fall back to the summary, as the fatal path always did. */
export interface RunRecordOverride {
  completedAt?: string;
  durationSeconds?: number;
  errorNote?: string;
}
let activeRunRecord: ((override?: RunRecordOverride) => Promise<void>) | null = null;
/**
 * Why schema detection failed, if it did. One thrown probe leaves every capability flag false and drops the
 * pipeline into its most degraded mode - no ingest_runs row, no source_id keys, no employer identity - while
 * the run still reported success. Recorded here because detection runs before the run summary exists, and
 * read when the record is written so the run cannot claim success while its capabilities are unknown.
 */
let schemaDetectionError: string | null = null;

/**
 * Features that turned themselves off during this run, and why. A swallowed exception used to leave the
 * feature disabled and the run green; anything recorded here makes the run record report 'warning' at
 * minimum, never 'success'. Deliberate fallbacks are NOT recorded - see the four named exceptions in
 * main() (kill switch, empty runs, keep all sources, ANALYZE).
 */
const degradedFeatures = new Map<string, string>();

/** Record a feature that degraded, and log it once. Never throws: a reporting path must not fail a run. */
/**
 * Boards read through an adapter's fallback this run, by `<source type>: <what it read instead>` (29 Dec 2026).
 *
 * Kept apart from `degradedFeatures` because it is a fact about a subset of the corpus, not about a feature of the run:
 * rippling is read from api.rippling.com's v1 list on every board because ats.rippling.com answers a Cloudflare
 * challenge on every path. The warning line already existed and only lived in the log; this puts the count on the run
 * row (`coverage.degraded_reads`) so the run's own record says which boards did not come from their board API.
 */
const degradedReads = new Map<string, number>();

function recordDegradedRead(sourceType: string, reason: string): void {
  const key = `${sourceType}: ${reason}`;
  degradedReads.set(key, (degradedReads.get(key) ?? 0) + 1);
}

function recordDegradation(feature: string, err: unknown): void {
  const reason = err instanceof Error ? err.message : String(err);
  degradedFeatures.set(feature, reason);
  console.warn(`   \u26a0\ufe0f [Degraded] ${feature}: ${reason}`);
}
/** Test seam: the real capability probe needs a live Supabase client. */
export function __setIngestRunsCapabilityForTests(value: boolean): void {
  hasIngestRunsTable = value;
}

/** Test seam: the real detection needs a live client that throws. */
export function __setSchemaDetectionErrorForTests(value: string | null): void {
  schemaDetectionError = value;
}

/** Test seam: the source_id capability is set by the real probe. */
export function __setSourceIdColumnForTests(value: boolean): void {
  hasSourceIdColumn = value;
}

/** Test seam: the two 22 Dec capabilities, set the way detectSchemaCapabilities would set them. */
export function __setBoardSeenCapabilitiesForTests(value: { table?: boolean; bulkFunction?: boolean }): void {
  if (typeof value.table === 'boolean') hasBoardSeenTable = value.table;
  if (typeof value.bulkFunction === 'boolean') hasBulkUpdateFunction = value.bulkFunction;
}

/** Test seam: the degraded-feature collector is module-level state. */
export function __setDegradedFeatureForTests(feature: string, reason: string | null): void {
  if (reason === null) degradedFeatures.delete(feature);
  else degradedFeatures.set(feature, reason);
}

/** Test seam: read what the run has recorded as degraded, so a suite can prove a throw was recorded and not lost. */
export function __getDegradedFeaturesForTests(): Map<string, string> {
  return new Map(degradedFeatures);
}

/**
 * Applies model category answers to the rows that are about to be written.
 *
 * This is the only place an AI answer becomes a job row, so it is a separate, exported step rather than a block
 * inline in the source loop: scripts/test-ingest-ai-enrichment-wiring.ts drives it with a stub runner and proves
 * an answer lands on the right row, role_category is recomputed from it, a settled row is untouched, and a throw
 * is recorded as a degradation. The loop's call to it is asserted in that suite too, from this file's source,
 * because a perfect step that nothing calls is the same bug as no step at all.
 *
 * A throwing runner is never a source failure: the rows keep their rules answers and the run records why.
 */
export async function applyAiCategoryEnrichment(
  jobs: NormalizedJob[],
  runner: Pick<AiEnrichmentRunner, 'enrich'>
): Promise<{ applied: number; degraded: string | null }> {
  if (jobs.length === 0) return { applied: 0, degraded: null };
  try {
    const assignments = await runner.enrich(jobs);
    let applied = 0;
    for (const a of assignments) {
      const target = jobs[a.index];
      // A runner that answers for a row it was not given cannot write anywhere.
      if (!target) continue;
      target.category = a.category;
      // role_category is derived from the category, so it is recomputed from the model's answer rather than
      // left as the rules derived it from 'other'.
      target.role_category = detectRoleCategory(target.title, a.category, target.skills);
      applied++;
    }
    return { applied, degraded: null };
  } catch (err) {
    recordDegradation('ai category enrichment', err);
    return { applied: 0, degraded: err instanceof Error ? err.message : String(err) };
  }
}
let hasSourceIdColumn = false;
let hasNormalizationColumns = false; // proposal 20261127 (checklist #21, #27), NOT APPLIED until the owner applies it
let hasEduLangColumns = false; // 20261206e (checklist #28), NOT APPLIED until the owner applies it
let hasEmployerIdentityColumn = false; // 20261206f (checklist #34), NOT APPLIED until the owner applies it
let hasSeniorityExperienceColumns = false; // 20261206g (checklist #16), NOT APPLIED until the owner applies it
let hasRemoteTimezoneColumn = false; // 20261206q (row 19 timezone), NOT APPLIED until the owner applies it; probed
let hasJobLocationsTable = false; // 20261206k (row 20), applied in prod 6 Dec; probed so older DBs still write everything else
let hasEligibleCountriesColumn = false; // 20261001 (checklist #19); probed so a DB without it still writes everything else
let hasDateProvenanceColumn = false; // 20261206i (checklist #38), NOT APPLIED until the owner applies it
let hasScoringInputsColumn = false; // 20261216a, NOT APPLIED until the owner applies it
let hasSupplementalColumns = false; // proposal 20261204g (row 84), probed only when SUPPLEMENTAL_JOB_FIELDS_ENABLED is on
let hasOccupationColumns = false; // proposal 20261204f (rows 24/15), probed only when OCCUPATION_CLASSIFIER_ENABLED is on
let hasApplicantCountColumns = false; // 20261206o (row 86), applied in prod 6 Dec; probed so older DBs still write everything else
let hasWorkAuthColumn = false; // proposal 20261204e (row 29), probed only when WORK_AUTH_REQUIREMENTS_ENABLED is on
let hasJobCityColumns = false; // 20261216b (row 296), probed only when INGEST_JOB_CITY is on
let hasDescriptionFetchResult = false; // 20270101m (row 335), NOT APPLIED until the owner applies it; probed
/** public.job_board_seen (22 Dec 2026 SQL). Probed, not assumed: a database without it stamps jobs as it always has. */
let hasBoardSeenTable = false;
/** public.jobs_apply_updates(jsonb) (22 Dec 2026 SQL). Probed with an empty call, which writes nothing. */
let hasBulkUpdateFunction = false;

// Entry-count guard, not a measured performance claim. Evicted companies
// follow the existing DB lookup path; correctness does not depend on a hit.
const companyCache = new LruCache<string, string>(5000); // slug -> company_id

// Initialize Supabase Client
function getSupabaseClient(): SupabaseClient | null {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    if (isDryRun) {
      console.warn('⚠️ [Ingest] Supabase credentials not found in env, proceeding in offline DRY-RUN mode.');
      return null;
    }
    console.error('❌ [Ingest] Missing Supabase credentials in environment:');
    if (!supabaseUrl) console.error('   - Missing: NEXT_PUBLIC_SUPABASE_URL / SUPABASE_URL');
    if (!serviceRoleKey) console.error('   - Missing: SUPABASE_SERVICE_ROLE_KEY / SUPABASE_SERVICE_KEY');
    console.error('   Please configure repository secrets in GitHub: Settings -> Secrets and variables -> Actions.');
    process.exit(1);
  }

  try {
    const parsed = new URL(supabaseUrl);
    console.log(`🔌 [Ingest] Initialized Supabase client for host: ${parsed.host}`);
  } catch {
    console.error(`❌ [Ingest] Invalid Supabase URL format in environment.`);
    process.exit(1);
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Detect database capabilities to remain 100% backward compatible before/after migrations
export async function detectSchemaCapabilities(supabase: SupabaseClient): Promise<void> {
  // Both slots are module state, so detection must start from a clean slate rather than depend on the
  // caller having reset them: a second detection in the same process would otherwise keep the first
  // run's reason and report a degradation this run does not have.
  schemaDetectionError = null;
  hasJobCityColumns = false;
  hasDescriptionFetchResult = false;
  degradedFeatures.clear();
  try {
    const { error: compErr } = await supabase.from('companies').select('id').limit(1);
    hasCompaniesTable = !compErr;
    if (hasCompaniesTable) {
      const { error: compHvErr } = await supabase.from('companies').select('canonical_domain, category').limit(1);
      hasHighVolumeCompanyColumns = !compHvErr;
    }

    const { error: descErr } = await supabase.from('job_descriptions').select('job_id').limit(1);
    hasJobDescriptionsTable = !descErr;
    if (hasJobDescriptionsTable) {
      const { error: secErr } = await supabase.from('job_descriptions').select('sections').limit(1);
      hasDescriptionSectionsColumn = !secErr;
    }

    // Migration 20261225c. Read beside the others so the stamp is written only where it can be.
    const { error: expiryStampErr } = await supabase.from('jobs').select('expired_at, expiry_reason').limit(1);
    hasExpiryStampColumns = !expiryStampErr;

    const { error: runsErr } = await supabase.from('ingest_runs').select('id').limit(1);
    hasIngestRunsTable = !runsErr;
    if (hasIngestRunsTable) {
      const { error: covErr } = await supabase.from('ingest_runs').select('coverage').limit(1);
      hasCoverageColumn = !covErr;
      // Migration 20261221a. Probed, not assumed: a run against a database that has not applied it must still write
      // its row, and it does, without the three columns.
      const { error: summaryErr } = await supabase.from('ingest_runs').select('total_failed, total_warnings, blocked_boards').limit(1);
      hasRunSummaryColumns = !summaryErr;
      // Migration 20261228c, probed on its own so the two can land independently.
      const { error: completedErr } = await supabase.from('ingest_runs').select('completed_boards').limit(1);
      hasCompletedBoardsColumn = !completedErr;
    }
    {
      const { error: catSrcErr } = await supabase.from('jobs').select('category_source, category_model_version').limit(1);
      hasCategoryProvenanceColumns = !catSrcErr;
    }

    const { error: verErr } = await supabase.from('jobs').select('verified').limit(1);
    hasVerifiedColumn = !verErr;

    const { error: hvJobErr } = await supabase
      .from('jobs')
      .select('role_category, top_keywords, dedupe_hash, is_remote, source_priority')
      .limit(1);
    hasHighVolumeJobColumns = !hvJobErr;

    const { error: normErr } = await supabase
      .from('jobs')
      .select('salary_annual_min, salary_annual_max, salary_period_inferred, salary_conversion_assumed, skill_requirements, skill_requirements_version')
      .limit(1);
    hasNormalizationColumns = !normErr;

    const { error: eduLangErr } = await supabase
      .from('jobs')
      .select('education_language_requirements, education_language_requirements_version')
      .limit(1);
    hasEduLangColumns = !eduLangErr;

    const { error: empIdErr } = await supabase.from('jobs').select('employer_identity').limit(1);
    hasEmployerIdentityColumn = !empIdErr;
    const { error: senExpErr } = await supabase.from('jobs').select('seniority_level').limit(1);
    hasSeniorityExperienceColumns = !senExpErr;
    const { error: eligErr } = await supabase.from('jobs').select('eligible_countries').limit(1);
    const { error: rtzErr } = await supabase.from('jobs').select('remote_timezone_constraint').limit(1);
    hasRemoteTimezoneColumn = !rtzErr;
    const { error: jlErr } = await supabase.from('job_locations').select('job_id').limit(1);
    hasJobLocationsTable = !jlErr;
    hasEligibleCountriesColumn = !eligErr;
    const { error: dateProvErr } = await supabase.from('jobs').select('posted_at_tz_provenance').limit(1);
    hasDateProvenanceColumn = !dateProvErr;
    // 20261216a: derived match-score inputs (skills + stated years, one value). Absent until the owner applies it.
    const { error: scoringInputsErr } = await supabase.from('jobs').select('scoring_inputs').limit(1);
    hasScoringInputsColumn = !scoringInputsErr;
    // 22 Dec 2026: the board-seen table and the bulk update function. Both are the owner's SQL; both are probed so a
    // database without them runs exactly as it did before, and so the ingest never writes to a table it has not seen.
    // The function probe is an empty call: p_updates = [] loops over no rows and returns no rows, so it proves the
    // signature without touching a job. A missing function answers 404 and costs one round trip per run.
    // Each probe is guarded on its own: a client without rpc, or a table read that throws instead of answering, must
    // leave the capability off rather than land in the catch below and blank every other capability with it.
    try {
      const { error: boardSeenErr } = await supabase.from('job_board_seen').select('source_id').limit(1);
      hasBoardSeenTable = !boardSeenErr;
    } catch {
      hasBoardSeenTable = false;
    }
    try {
      const { error: bulkFnErr } = await supabase.rpc('jobs_apply_updates', { p_updates: [] });
      hasBulkUpdateFunction = !bulkFnErr;
    } catch {
      hasBulkUpdateFunction = false;
    }
    if (ingestFlagOn(process.env[INGEST_BOARD_SEEN_FLAG]) && !hasBoardSeenTable) {
      console.warn(`[Board Seen] ${INGEST_BOARD_SEEN_FLAG} is on but public.job_board_seen is absent; every board stamps its jobs as before.`);
    }
    if (ingestFlagOn(process.env[INGEST_BULK_UPDATES_FLAG]) && !hasBulkUpdateFunction) {
      console.warn(`[Bulk Updates] ${INGEST_BULK_UPDATES_FLAG} is on but public.jobs_apply_updates(jsonb) is absent; updates stay one row per call.`);
    }
    const { error: appCntErr } = await supabase.from('jobs').select('applicant_count, applicant_count_source, applicant_count_at').limit(1);
    hasApplicantCountColumns = !appCntErr;
    if (process.env[SUPPLEMENTAL_FLAG] === 'true') {
      const { error: supErr } = await supabase.from('jobs').select('recruiter, easy_apply').limit(1);
      hasSupplementalColumns = !supErr;
      if (supErr) console.warn('[Supplemental] flag is on but the 20261204g columns are missing; nothing extra is written.');
    }
    if (process.env[OCCUPATION_FLAG] === 'true') {
      const { error: occErr } = await supabase.from('jobs').select('normalized_title, occupation_code, occupation_reason, occupation_evidence').limit(1);
      hasOccupationColumns = !occErr;
      if (occErr) console.warn('[Occupation] flag is on but 20261204f columns are missing; occupation is not written.');
    }
    if (process.env[WORK_AUTH_REQUIREMENTS_FLAG] === 'true') {
      const { error: waErr } = await supabase.from('jobs').select('work_authorization_requirements').limit(1);
      hasWorkAuthColumn = !waErr;
      if (waErr) console.warn('[WorkAuth] flag is on but the 20261204e column is missing; nothing extra is written.');
    }
    if (process.env[JOB_CITY_FLAG] === 'true') {
      const { error: cityErr } = await supabase.from('jobs').select(JOB_CITY_COLUMNS.join(', ')).limit(1);
      hasJobCityColumns = !cityErr;
      if (cityErr) console.warn('[Job City] flag is on but the 20261216b columns are missing; no city is written.');
    }
  } catch (err: any) {
    // Loud and recorded, not a console line: this catch disables every capability flag at once.
    schemaDetectionError = err instanceof Error ? err.message : String(err);
    console.warn(`[Schema Detection Warning]: ${schemaDetectionError}`);
    console.warn('   ⚠️ Schema capabilities are UNKNOWN for this run: ingest_runs recording, source_id keys, employer identity and every optional column fall back to off.');
  }

  // On its own, so a client that cannot answer it leaves every other capability as it was.
  try {
    const { error: resultErr } = await supabase.from('jobs').select(DESCRIPTION_FETCH_RESULT_COLUMN).limit(1);
    hasDescriptionFetchResult = !resultErr;
  } catch {
    hasDescriptionFetchResult = false;
  }

  // 20261116d adds jobs.source_id; once present every write must carry it (see assertCanonicalSourceIds).
  // Outside the best-effort try above: false only when the column is truly missing; a transient probe
  // error is retried and then aborts the run, never falling back to writes without source_id.
  hasSourceIdColumn = await probeJobsColumn(supabase, 'source_id');

  console.log(`Schema capabilities: companies=${hasCompaniesTable} (hv=${hasHighVolumeCompanyColumns}), job_descriptions=${hasJobDescriptionsTable} (sections=${hasDescriptionSectionsColumn}), edulang_cols=${hasEduLangColumns}, ingest_runs=${hasIngestRunsTable}, coverage_col=${hasCoverageColumn}, verified_col=${hasVerifiedColumn}, hv_job_cols=${hasHighVolumeJobColumns}, normalization_cols=${hasNormalizationColumns}, employer_identity_col=${hasEmployerIdentityColumn}, seniority_experience_cols=${hasSeniorityExperienceColumns}, eligible_countries_col=${hasEligibleCountriesColumn}, date_provenance_col=${hasDateProvenanceColumn}, source_id_col=${hasSourceIdColumn}, description_fetch_result_col=${hasDescriptionFetchResult}, board_seen_table=${hasBoardSeenTable}, bulk_update_fn=${hasBulkUpdateFunction}`);
}

/**
 * Row 26: the persisted description-section model (descriptionSectionPersistence) written beside
 * description_text whenever the owner-applied columns exist. description_text stays authoritative;
 * sections carries the extracted model in storage form (unassigned prose is not duplicated).
 */
function descriptionSectionsFields(description: string, source?: string | null, sourceJobId?: string | number | null, descriptionFull?: string | null): { sections: unknown; sections_version: string } | Record<string, never> {
  if (!hasDescriptionSectionsColumn) return {};
  // A sections-extraction failure must never fail a job write: degrade to no sections fields.
  try {
    const model = buildDescriptionSectionModel({
      description,
      // Sections are a pure function of text, so the untruncated adapter body is parsed when the adapter has one.
      descriptionFull: descriptionFull ?? null,
      source: source ?? null,
      sourceRowId: sourceJobId ?? null,
      parserVersion: DESCRIPTION_SECTIONS_VERSION,
    });
    return { sections: persistedSectionsForStorage(model), sections_version: model.contractVersion };
  } catch (err) {
    recordDegradation('description sections', err);
    return {};
  }
}

// Companies seen this run whose logo is not an eligible hosted logo. They are enqueued once at the end
// of the run for the shared logo repair worker (scripts/repair-company-logos.ts); ingestion never
// resolves, uploads or stores logos itself, so it is never blocked by branding.
const logoRepairQueue = new Set<string>();
/** Companies queued for the logo repair worker in this run (read-only view, for tests and summaries). */
export const pendingLogoRepairIds = (): string[] => Array.from(logoRepairQueue);

// Resolve or create company record in companies table
export async function getOrCreateCompany(
  supabase: SupabaseClient,
  companyName: string,
  slug: string,
  atsType: string,
  _sampleApplyUrl?: string, // kept for callers; logo resolution moved to the repair worker
  opts?: { boardTarget?: string; slugIndex?: Map<string, string> }
): Promise<string | null> {
  if (!hasCompaniesTable || !slug) return null;

  // Resolution is deterministic, in this order:
  //   1. the raw board target. Discovery creates a company with slug = target for every board it
  //      finds, so this is the exact row even when the target is a host or a path and the insert
  //      slug has to be derived from the name.
  //   2. the slug this run would insert.
  // Step 2 is a heuristic and can put a board on another employer's row when the board has no row
  // of its own and that slug is taken (Comeet "island/09.00A" against a greenhouse board at
  // "island", for example). It is kept because the alternative is a unique-slug insert failure
  // that leaves company_id null. It decides identity only in that case, never when the board's own
  // row exists.
  const lookupSlugs = opts?.boardTarget && opts.boardTarget !== slug ? [opts.boardTarget, slug] : [slug];

  // The cache is consulted under the first key the lookup will actually use, and a row is cached
  // only under the exact slug it exists under. Caching a row under the derived slug as well would
  // hand that slug to whichever board is processed next, which is another employer's row wherever
  // one board's target is another board's name-derived slug.
  const cached = companyCache.get(lookupSlugs[0]);
  if (cached) return cached;

  // The shard prefetches every board's company in a handful of queries, so the common case needs no
  // round trip here at all. Misses fall through to the exact lookups below.
  if (opts?.slugIndex) {
    for (const candidate of lookupSlugs) {
      const known = opts.slugIndex.get(candidate);
      if (known) {
        companyCache.set(candidate, known);
        return known;
      }
    }
  }

  try {
    for (const candidate of lookupSlugs) {
      const { data: existing, error: lookupError } = await supabase
        .from('companies')
        .select('id, logo_url, domain')
        .eq('slug', candidate)
        .maybeSingle();

      if (lookupError) {
        // A read that failed is not "no row": going on to the next slug, or to the insert, could put this board on
        // another employer's row. No company this run, and the summary says why.
        recordDegradation('company resolution', lookupError.message);
        return null;
      }
      if (existing?.id) {
        companyCache.set(candidate, existing.id);
        logoRepairQueue.add(existing.id); // SQL enqueue keeps only companies without an eligible logo
        return existing.id;
      }
    }

    const { data: inserted, error: insertError } = await supabase
      .from('companies')
      .insert([
        {
          name: companyName,
          slug: slug,
          ats_type: atsType,
          enabled: true,
          last_success_at: new Date().toISOString(),
          ...(hasHighVolumeCompanyColumns ? { category: detectCompanyCategory(companyName, slug, null) } : {}),
        },
      ])
      .select('id')
      .maybeSingle();

    if (inserted?.id) {
      companyCache.set(slug, inserted.id);
      opts?.slugIndex?.set(slug, inserted.id);
      logoRepairQueue.add(inserted.id);
      return inserted.id;
    }
    if (insertError?.code === '23505') {
      // Another shard inserted this slug between the lookup and the insert. Its row is the one to use.
      const { data: raced } = await supabase.from('companies').select('id').eq('slug', slug).maybeSingle();
      if (raced?.id) {
        companyCache.set(slug, raced.id);
        opts?.slugIndex?.set(slug, raced.id);
        logoRepairQueue.add(raced.id);
        return raced.id;
      }
    }
    if (insertError) recordDegradation('company resolution', insertError.message);
  } catch (err) {
    // A board with no company row loses its company_id and its logo: degraded, not silent.
    recordDegradation('company resolution', err);
  }
  return null;
}

/**
 * Batched ingest bookkeeping.
 *
 * Every ATS board needs three things per run: its company row, a board health write, and a scan for
 * jobs that disappeared from the board. Issued per source that is four to five database round trips
 * per board, which is what made shards exceed the 75-minute job timeout once 9,094 boards became
 * employer ATS sources. These helpers do the same work in a bounded number of statements, and keep
 * every destructive guard exactly as it was.
 */

/** Rows per statement for the batched reads and writes. */
export const INGEST_DB_CHUNK = 200;

export type CompanyPrefetch = {
  /** company slug -> company id */
  slugIndex: Map<string, string>;
  /** `${ats_type}|${slug}` -> the board row as stored, for boards that have one */
  boardRows: Map<string, { last_job_count: number | null }>;
};

export type BoardHealth = {
  atsType: string;
  target: string;
  companyId: string | null;
  jobCount: number;
};

export type DisappearanceCheck = {
  sourceId: string | null;
  atsType: string;
  target: string;
  companyName: string;
  companyId: string | null;
  returned: Set<string>;
  skipReason: 'empty' | 'incomplete' | null;
  /**
   * The adapter read the whole listing but only part of the bodies (29 Dec 2026). Absent means the two were not
   * distinguished, which is every adapter that never sets it. It shields and never expires: the board answered, so it
   * is live, but a body-only pass is still no licence to expire rows it did not return.
   */
  partialBodies?: boolean;
  /**
   * The read's completeness verdict - the same object recorded in job_fetch_evidence (26 Dec 2026). A close needs
   * closeAllowedByVerdict(closeVerdict); absent means no verdict was computed, and that never closes a row.
   */
  closeVerdict?: Completeness | null;
};

/** One read for the shard's companies and one for its board rows, instead of one per board. */
export async function prefetchCompanyState(
  supabase: SupabaseClient,
  sources: { name: string; type: string; target: string }[]
): Promise<CompanyPrefetch> {
  const state: CompanyPrefetch = { slugIndex: new Map(), boardRows: new Map() };
  const companySlugs = new Set<string>();
  const boardSlugs = new Set<string>();

  for (const source of sources) {
    // Employer boards AND employer careers pages: the resolve below creates a company for both, so both have to be
    // prefetched or a careers-page board pays one lookup per board for a row this query could have carried.
    if (!isEmployerBoardSourceType(source.type)) continue;
    const target = (source.target || '').trim();
    if (!target) continue;
    boardSlugs.add(target);
    companySlugs.add(target);
    const derived = boardCompanySlug(target, stripBoardTypeSuffix(source.name));
    if (derived) companySlugs.add(derived);
  }

  const companies = Array.from(companySlugs);
  for (let i = 0; i < companies.length; i += INGEST_DB_CHUNK) {
    const { data, error } = await supabase
      .from('companies')
      .select('id, slug')
      .in('slug', companies.slice(i, i + INGEST_DB_CHUNK));
    if (error) throw new Error(error.message);
    for (const row of (data || []) as { id?: string; slug?: string }[]) {
      if (!row?.id || !row?.slug) continue;
      state.slugIndex.set(row.slug, row.id);
    }
  }

  const boards = Array.from(boardSlugs);
  for (let i = 0; i < boards.length; i += INGEST_DB_CHUNK) {
    const { data, error } = await supabase
      .from('company_boards')
      .select('ats_type, slug, last_job_count')
      .in('slug', boards.slice(i, i + INGEST_DB_CHUNK));
    if (error) throw new Error(error.message);
    for (const row of (data || []) as { ats_type?: string; slug?: string; last_job_count?: number | null }[]) {
      if (!row?.ats_type || !row?.slug) continue;
      state.boardRows.set(`${row.ats_type}|${row.slug}`, { last_job_count: row.last_job_count ?? null });
    }
  }

  return state;
}

/**
 * Board success tracking for a batch of boards.
 *
 * Every field written here is a column value the board's own row owns, so a keyed upsert carries the
 * whole batch in one statement: `company_boards` keys on the (ats_type, slug) pair discovery already
 * upserts on, and `companies` keys on the primary key. Rows are only included when the prefetch saw
 * them, so the upsert can update an existing row and never introduces one. Per-board job counts ride
 * along in the same statement, which is what removes the row-by-row writes this used to do.
 *
 * A failed upsert falls back to the chunked constant-field update: board health still lands, and the
 * job counts are skipped for that batch rather than retried row by row.
 */
export async function flushBoardHealth(
  supabase: SupabaseClient,
  entries: BoardHealth[],
  state: CompanyPrefetch
): Promise<void> {
  if (entries.length === 0) return;
  const now = new Date().toISOString();

  // One row per company. When several boards share an employer the last one wins, which is what the
  // previous per-board writes settled on.
  const companyCounts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.companyId) companyCounts.set(entry.companyId, entry.jobCount);
  }
  const companyRows = Array.from(companyCounts.entries()).map(([id, jobCount]) => ({
    id,
    failure_count: 0,
    enabled: true,
    last_success_at: now,
    last_job_count: jobCount,
  }));
  for (let i = 0; i < companyRows.length; i += INGEST_DB_CHUNK) {
    const chunk = companyRows.slice(i, i + INGEST_DB_CHUNK);
    const { error } = await supabase.from('companies').upsert(chunk, { onConflict: 'id' });
    if (error) {
      console.warn(`   \u26a0\ufe0f Company success update fell back to a plain update: ${error.message}`);
      await supabase
        .from('companies')
        .update({ failure_count: 0, enabled: true, last_success_at: now })
        .in('id', chunk.map((row) => row.id));
    }
  }

  // One row per board that has a board row of its own; a board discovery never recorded is left alone.
  const boardRows = new Map<string, { ats_type: string; slug: string; jobCount: number }>();
  for (const entry of entries) {
    const key = `${entry.atsType}|${entry.target}`;
    if (!state.boardRows.has(key)) continue;
    boardRows.set(key, { ats_type: entry.atsType, slug: entry.target, jobCount: entry.jobCount });
  }
  const boardPayload = Array.from(boardRows.values()).map((row) => ({
    ats_type: row.ats_type,
    slug: row.slug,
    failure_count: 0,
    enabled: true,
    last_success_at: now,
    last_job_count: row.jobCount,
  }));
  for (let i = 0; i < boardPayload.length; i += INGEST_DB_CHUNK) {
    const chunk = boardPayload.slice(i, i + INGEST_DB_CHUNK);
    const { error } = await supabase.from('company_boards').upsert(chunk, { onConflict: 'ats_type,slug' });
    if (error) {
      console.warn(`   \u26a0\ufe0f Board success update fell back to a plain update: ${error.message}`);
      const byType = new Map<string, string[]>();
      for (const row of chunk) {
        const list = byType.get(row.ats_type) || [];
        list.push(row.slug);
        byType.set(row.ats_type, list);
      }
      for (const [atsType, slugs] of Array.from(byType.entries())) {
        await supabase
          .from('company_boards')
          .update({ failure_count: 0, enabled: true, last_success_at: now })
          .eq('ats_type', atsType)
          .in('slug', slugs);
      }
    }
  }
}

/**
 * Why a board's disappearance detection has to be skipped, or null when it can run.
 *
 * It must be a fact about THIS board. The first version also skipped whenever the run had accumulated its job cap,
 * which is a fact about the run: in the 01:16Z run on 22 Dec that marked 248 of 1,830 boards as incomplete, every one
 * of them in the run's last third, so their dead postings were never expired and stayed active for ever. A board that
 * answered in full can be expired safely no matter how much of the run's budget was already spent.
 */
export function disappearanceSkipReason(
  validJobs: number,
  listingCut: boolean,
  failed: number
): "empty" | "incomplete" | null {
  if (validJobs === 0) return "empty";
  if (listingCut || failed > 0) return "incomplete";
  return null;
}

/**
 * Whether this board's fetch is known to have returned less than its listing (22 Dec 2026).
 *
 * The expiry rule reads `returned` as the board's listing and expires every stored row it does not contain, so a
 * subset is a licence to expire live jobs. Two signals say the rows in hand are a subset, and neither depends on an
 * adapter remembering a new rule for the next adapter:
 *   - the adapter declared it (`ctx.partialListing`) - the Rippling v1 fallback, whose detail pass only fills a
 *     subset of the board by construction; and
 *   - the adapter reported a page that failed, which is how every paginated adapter publishes a truncated listing
 *     (the page ceiling path).
 * The cost of being wrong here is one run of skipped expiry on a board; the cost of missing it is expired live jobs.
 */
export function listingIsPartial(
  ctx?: { partialListing?: boolean; report?: { pages?: Array<{ status?: string }> } | null } | null
): boolean {
  if (!ctx) return false;
  if (ctx.partialListing) return true;
  return (ctx.report?.pages ?? []).some((page) => page?.status === "error");
}

/**
 * A board this run declined to judge for disappearance (22 Dec 2026), kept so the decision survives the run.
 *
 * Only the boards whose listing could not be trusted are carried: a board that answered with nothing is a quiet board
 * and would fill the list with hundreds of names every run. `incomplete` means the listing was capped, partial or
 * failed, which is exactly the case where expiring against it would have expired live jobs.
 */
export interface ExpirySkippedBoard {
  source_key: string;
  type: string;
  target: string;
  reason: 'incomplete';
}

export async function expireDisappeared(
  supabase: SupabaseClient,
  checks: DisappearanceCheck[]
): Promise<{ expired: number; boards: number; skipped: ExpirySkippedBoard[] }> {
  const skipped: ExpirySkippedBoard[] = checks
    .filter((check) => check.skipReason === 'incomplete')
    .map((check) => ({
      source_key: `${check.atsType}:${check.target}`,
      type: check.atsType,
      target: check.target,
      reason: 'incomplete' as const,
    }));
  // The verdict gate (26 Dec 2026): a listing the adapter calls whole still closes nothing unless the read's own
  // completeness verdict allows it (src/lib/ingestion/expiryGate.ts).
  const unproven = checks.filter((check) => !check.skipReason && check.sourceId && !closeAllowedByVerdict(check.closeVerdict));
  if (unproven.length > 0) {
    const byReason = new Map<string, number>();
    for (const check of unproven) byReason.set(verdictReason(check.closeVerdict), (byReason.get(verdictReason(check.closeVerdict)) ?? 0) + 1);
    console.log(
      `   [Disappearance Detection] ${unproven.length} board(s) not judged: the read was not provably whole ` +
        `(${Array.from(byReason.entries()).map(([r, n]) => `${r} ${n}`).join(', ')}), so no stored row was closed against it.`
    );
    for (const check of unproven) {
      skipped.push({ source_key: `${check.atsType}:${check.target}`, type: check.atsType, target: check.target, reason: 'incomplete' as const });
    }
  }
  const live = checks.filter((check) => !check.skipReason && check.sourceId && closeAllowedByVerdict(check.closeVerdict));
  // The boards expiry declined to judge, named by count rather than by name: a run that skips expiry on a hundred
  // boards looks exactly like a run that found nothing to expire, and only one of those is a feed that is being kept.
  const incomplete = checks.filter((check) => check.skipReason === 'incomplete');
  if (incomplete.length > 0) {
    console.log(
      `   [Disappearance Detection] ${incomplete.length} board(s) skipped: the listing was partial, capped or failed, ` +
        'so no stored row was expired against it this run.'
    );
  }
  if (live.length === 0) return { expired: 0, boards: 0, skipped };


  const bySource = new Map<string, DisappearanceCheck>();
  for (const check of live) bySource.set(check.sourceId as string, check);

  const sourceIds = Array.from(bySource.keys());
  const activeBySource = new Map<string, { id: string; source_job_id: string | null }[]>();
  for (let i = 0; i < sourceIds.length; i += INGEST_DB_CHUNK) {
    const { data, error } = await supabase
      .from('jobs')
      .select('id, source_id, source_job_id')
      .eq('is_active', true)
      .in('source_id', sourceIds.slice(i, i + INGEST_DB_CHUNK));
    if (error) throw new Error(error.message);
    for (const row of (data || []) as { id: string; source_id: string | null; source_job_id: string | null }[]) {
      if (!row?.source_id) continue;
      const list = activeBySource.get(row.source_id) || [];
      list.push({ id: row.id, source_job_id: row.source_job_id });
      activeBySource.set(row.source_id, list);
    }
  }

  const toExpire: string[] = [];
  let boards = 0;
  for (const [sourceId, check] of Array.from(bySource.entries())) {
    const dbActive = activeBySource.get(sourceId) || [];
    if (dbActive.length === 0) continue;
    // Destructive safety guard: a drop of more than half on a board with more than 5 active jobs is
    // a partial or paginated outage, never proof that the roles were removed.
    if (dbActive.length > 5 && check.returned.size < dbActive.length * 0.5) {
      console.warn(
        `   \u26a0\ufe0f [Destructive Safety] Anomaly detected: returned ${check.returned.size} jobs vs ${dbActive.length} active in DB (>50% drop) for ${check.atsType}/${check.target}. Preserving active jobs.`
      );
      continue;
    }
    const gone = dbActive.filter((job) => !check.returned.has(job.source_job_id || '')).map((job) => job.id);
    if (gone.length > 0) {
      toExpire.push(...gone);
      boards += 1;
    }
  }
  if (toExpire.length === 0) return { expired: 0, boards: 0, skipped };

  const now = new Date().toISOString();
  let expired = 0;
  for (let i = 0; i < toExpire.length; i += INGEST_DB_CHUNK) {
    const chunk = toExpire.slice(i, i + INGEST_DB_CHUNK);
    const { error } = await supabase
      .from('jobs')
      .update({ is_active: false, status: 'expired', expires_at: now, ...expiryStamp(now) })
      .in('id', chunk);
    if (!error) expired += chunk.length;
  }
  if (expired > 0) {
    console.log(`   \ud83d\udc89 Disappearance Detection: Expired ${expired} obsolete jobs across ${boards} ATS board(s) verified removed from the source.`);
  }
  return { expired, boards, skipped };
}

/** Rows one board-seen read asks for at a time. PostgREST returns at most 1,000 by default. */
export const BOARD_SEEN_PAGE = 1000;

/** One board's pending board-seen decision: its check, the unchanged ids it collected, and whose stats they belong to. */
export interface BoardSeenEntry {
  check: DisappearanceCheck;
  ids: string[];
  stats: SourceStats;
  sourceName: string;
  /** The instant this run fetched the board. The board row's seen_at, and the guard on which rows may be expired. */
  fetchInstant: string;
  /**
   * 'expire' (default): judge the board and close the jobs it no longer lists, as an ATS board has always been.
   * 'shield' (25 Dec 2026): write the board row and nothing else - no active-row read, no expiry, no per-job stamp.
   * A feed board gets 'shield' and never 'expire': a shield row on a feed board is safe, because it only lasts while
   * the board keeps being read successfully, while expiring a feed board's jobs is not. Those two decisions must
   * never travel together.
   */
  mode?: 'expire' | 'shield';
}

/** What the board-seen pass did with a board. 'stamp' always means the jobs were stamped as the old path does. */
export type BoardSeenOutcome =
  | { mode: 'board'; expired: number; boardRows: number }
  | { mode: 'stamp'; reason: string };

/**
 * Every active row of one board, read in pages of 1,000 ordered by id.
 *
 * This is the read today's expireDisappeared does not have: it selects the board's active rows in one statement and
 * PostgREST stops at 1,000, so on a board with more than that the comparison is against a truncated set - a row past
 * the cap would look removed and be expired while the board still lists it. Paging by id is the fix, and it is why
 * board-seen could not simply reuse the existing read.
 *
 * Throws on a failed page: the caller turns that into stamps, never into an expiry.
 */
export async function readActiveBoardRows(
  supabase: any,
  sourceId: string
): Promise<Array<{ id: string; source_job_id: string | null; last_seen_at: string | null }>> {
  const rows: Array<{ id: string; source_job_id: string | null; last_seen_at: string | null }> = [];
  let cursor: string | null = null;
  for (;;) {
    let query = supabase
      .from('jobs')
      .select('id, source_job_id, last_seen_at')
      .eq('source_id', sourceId)
      .eq('is_active', true)
      .order('id', { ascending: true })
      .limit(BOARD_SEEN_PAGE);
    if (cursor) query = query.gt('id', cursor);
    const { data, error } = await query;
    if (error) throw new Error(error.message || String(error));
    const page = (data || []) as Array<{ id: string; source_job_id: string | null; last_seen_at: string | null }>;
    rows.push(...page);
    if (page.length < BOARD_SEEN_PAGE) return rows;
    cursor = page[page.length - 1].id;
  }
}

/**
 * The stamp that rides in the same update that expires a row (27 Dec 2026).
 *
 * `expired_at` and `expiry_reason` are the only record of why a row went, and cleanup has written both since 25 Dec.
 * The ingest's own board sweep - which takes most of the cohort, because a row a complete read did not list never
 * reaches cleanup at all - wrote neither, so the largest group of expired rows was the one group with no reason on it.
 * Same shape, same vocabulary (src/lib/jobs/expiryReason), one statement.
 *
 * The bucket is `unseen` by definition here: a row leaves through this sweep because a complete read of its board did
 * not list it. It is not the posted_at ceiling and not the expires_at stamp, and writing `expires_at` for it would
 * have said the row died of a date it never reached.
 */
export function expiryStamp(
  nowIso: string,
  supported: boolean = hasExpiryStampColumns
): { expired_at: string; expiry_reason: string } | Record<string, never> {
  if (!supported) return {};
  return { expired_at: nowIso, expiry_reason: INGEST_SWEEP_BUCKET };
}

/**
 * Close the jobs a board no longer lists.
 *
 * Same statement expireDisappeared issues, kept as one function so the two paths cannot write a different shape:
 * is_active = false, status = 'expired', expires_at = now, plus the stamp above. The caller has already applied the
 * destructive guard.
 */
export async function expireJobIds(supabase: any, ids: string[]): Promise<{ expired: number; error: string | null }> {
  if (ids.length === 0) return { expired: 0, error: null };
  const now = new Date().toISOString();
  let expired = 0;
  for (let i = 0; i < ids.length; i += INGEST_DB_CHUNK) {
    const chunk = ids.slice(i, i + INGEST_DB_CHUNK);
    const { error } = await supabase
      .from('jobs')
      .update({ is_active: false, status: 'expired', expires_at: now, ...expiryStamp(now) })
      .in('id', chunk);
    if (error) return { expired, error: error.message || String(error) };
    expired += chunk.length;
  }
  return { expired, error: null };
}

/**
 * The one write the shield consists of: one row for this board, at this instant, with the jobs it returned.
 *
 * Extracted so the shield-only path and the expiring path cannot write a different shape, and so "one row per board"
 * is a property of a single function rather than a claim about two call sites.
 */
async function writeBoardSeenRow(
  supabase: any,
  sourceId: string,
  seenAt: string,
  jobCount: number
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const boardWrite = await jobsWrite(
    () => supabase.rpc('record_job_boards_seen', { p_boards: [{ source_id: sourceId, seen_at: seenAt, job_count: jobCount }] }),
    { rows: 1 }
  );
  if (boardWrite.status === 'deferred') return { ok: false, reason: 'board row deferred by the write gate' };
  const boardError = (boardWrite.value as { error?: { message?: string } | null } | undefined)?.error;
  if (boardError) return { ok: false, reason: `board row failed (${boardError.message || 'unknown'})` };
  return { ok: true };
}

/**
 * Which listing verdicts count as "this board was seen" (25 Dec 2026).
 *
 * The shield row means one thing: the board was read, and nothing was hidden from us. So it is written only when the
 * listing we judged is the board's whole listing - the fetch was not cut, not partial, not capped, and did not fail
 * (`disappearanceSkipReason` returns null or 'empty' for exactly those cases). 'incomplete' is not evidence about
 * the board's jobs, so it writes nothing.
 *
 * A complete listing that returned zero jobs counts: the shield says the board was SEEN, not that it had jobs. An
 * empty board whose row is never written is a board whose stored jobs expire on the 7-day clock while the board is
 * still live - which is the opposite of what this row exists for.
 *
 * What this deliberately does not require: a source-reported total. Most sources report none, so `total_unknown` is
 * the default verdict in job_fetch_evidence, and requiring a total would leave exactly the boards this patch exists
 * for unshielded. The bar here is the ingest's own listing verdict - read whole, not cut - which is the strongest
 * signal this layer holds.
 */
export function boardSeenQualifies(skipReason: 'empty' | 'incomplete' | null): boolean {
  return skipReason === null || skipReason === 'empty';
}

/**
 * The board-seen entries the disappearance loop will never reach: every entry whose check is not in `checks`.
 *
 * This exists because of a real defect in the first cut of this patch (25 Dec 2026): the flush drains by check, and
 * a feed board's check is deliberately NOT in `checks` - expiry stays ATS-only - so every feed entry was spliced off
 * the queue and dropped, while the code read as though it had written them. The routing is a property worth testing
 * on its own, so it lives here rather than inline.
 */
export function boardSeenEntriesOutsideChecks(entries: BoardSeenEntry[], checks: DisappearanceCheck[]): BoardSeenEntry[] {
  const handled = new Set(checks);
  return entries.filter((entry) => !handled.has(entry.check));
}

/**
 * What applyBoardSeen should do with one board, decided without touching the database.
 *
 * Pure on purpose: the row count and the "no per-job write" rule are properties of this decision, so they can be
 * tested without a fake Supabase. `write` is one board row per board per visit; `expire` is the ATS-only half.
 */
/**
 * Whether the board answered at all this visit, which is a different question from whether its listing can be trusted
 * to expire rows (29 Dec 2026). A failed page is not an answer; a total that disagrees with the rows, or a board that
 * publishes no total, still answered. The shield is a liveness stamp, so it asks this one.
 */
export function boardAnswered(verdict: Completeness | null | undefined): boolean {
  return !!verdict && !FAILED_READ_REASONS.has(verdict.reason);
}

export function boardSeenPlanFor(entry: BoardSeenEntry): { write: boolean; expire: boolean; jobCount: number; reason: string } {
  const check = entry.check;
  const jobCount = check.returned?.size ?? 0;
  if (!check.sourceId) return { write: false, expire: false, jobCount, reason: 'no canonical source id' };
  if (!boardSeenQualifies(check.skipReason)) {
    // A board that read its whole listing and only part of the bodies answered, and its rows are on the board, so it
    // is live and gets its row. The expiry half stays blocked: `expire: false` here, and the listing flag that put
    // skipReason at `incomplete` is untouched, so nothing this branch touches can expire a row (29 Dec 2026).
    if (check.skipReason === 'incomplete' && check.partialBodies && boardAnswered(check.closeVerdict)) {
      return { write: true, expire: false, jobCount, reason: 'listing answered, bodies were a subset; shield only' };
    }
    return { write: false, expire: false, jobCount, reason: `listing was ${check.skipReason}` };
  }
  // The listing was read whole and only the bodies were a subset (29 Dec 2026). The board answered, so it is live and
  // gets its row - that is what the shield is for - and nothing is expired against it, because a body-only pass is
  // still not the board. Before the split, rippling boards were neither stamped nor expired: 495 read in seven days,
  // 0 stamped, and their jobs died on their own dates after a clean read.
  if (check.partialBodies) {
    return { write: true, expire: false, jobCount, reason: 'listing read whole, bodies were a subset; shield only' };
  }
  const mode = entry.mode ?? 'expire';
  if (mode === 'shield') return { write: true, expire: false, jobCount, reason: 'shield only' };
  // A complete listing that returned nothing has nothing to expire, and reading the board's rows to prove that would
  // be the per-job work this row exists to avoid.
  if (check.skipReason === 'empty') return { write: true, expire: false, jobCount: 0, reason: 'complete and empty' };
  // The board was read and answered, so its liveness row is still written; it only closes rows on a whole verdict.
  if (!closeAllowedByVerdict(check.closeVerdict)) {
    return { write: true, expire: false, jobCount, reason: `read not provably whole (${verdictReason(check.closeVerdict)})` };
  }
  return { write: true, expire: true, jobCount, reason: 'judged' };
}

/**
 * The reasons a run carries about boards it stamped instead of shielding (28 Dec 2026).
 *
 * The board-seen pass already decides, per board, WHY it declined: `judged`, `shield only`, `complete and empty`,
 * `read not provably whole (verdict)`, `listing was incomplete`, `no canonical source id`, or a failed write. Until
 * now the flush used that reason to choose a path and then dropped it, so the run said a board was stamped and never
 * why. A board that stopped being shielded therefore read exactly like a board that stopped being read, and both
 * read like a board that had died.
 *
 * The cap is a bound on the JSONB, not on the decision: past two hundred boards the reasons stop and the count is
 * still exact, which is the trade the report's expiry table already makes.
 */
export const BOARD_SEEN_STAMPED_CAP = 200;

export function boardSeenStampedEntry(check: DisappearanceCheck, reason: string): BoardSeenStampedBoard {
  return { source_key: `${check.atsType}:${check.target}`, type: check.atsType, reason };
}

/**
 * What the flush records for one board's outcome: the reason when the pass stamped, nothing when it shielded.
 *
 * One function so the decision is testable without a database, and so both flush sites (the ATS loop and the
 * non-ATS pass) cannot drift apart in what they record.
 */
export function boardSeenStampRecord(
  list: readonly BoardSeenStampedBoard[] | undefined,
  check: DisappearanceCheck,
  outcome: BoardSeenOutcome
): BoardSeenStampedBoard[] | undefined {
  // The list is returned unchanged when the pass shielded the board, and it is never mutated in place: `addBoardSeenStamped`
  // copies. The cast says that, so the shield path does not pay for a copy per board.
  if (outcome.mode !== 'stamp') return list as BoardSeenStampedBoard[] | undefined;
  return addBoardSeenStamped(list, boardSeenStampedEntry(check, outcome.reason));
}

/** Append one board's stamp reason, stopping at the cap. Pure, so the cap and the shape are testable without a DB. */
export function addBoardSeenStamped(
  list: readonly BoardSeenStampedBoard[] | undefined,
  entry: BoardSeenStampedBoard
): BoardSeenStampedBoard[] {
  const current = list ? [...list] : [];
  if (current.length >= BOARD_SEEN_STAMPED_CAP) return current;
  current.push(entry);
  return current;
}

/**
 * The one line the artifact prints for these reasons, or null when there are none.
 *
 * Null rather than a zero on purpose: a run with no stamp reasons must not print "0 boards stamped", because that
 * reads as "the pass found nothing to stamp" when the pass may not have run at all.
 */
export function boardSeenStampedLine(entries: readonly BoardSeenStampedBoard[] | undefined): string | null {
  const list = entries ?? [];
  if (list.length === 0) return null;
  return `- board seen: ${list.length} board(s) stamped per job instead of one liveness row - the reason each one declined is below`;
}

/**
 * One board's board-seen decision, made once the whole board has been read (22 Dec 2026).
 *
 * The rule, in order, and every failure lands on the same safe side:
 *   1. the listing must be complete - an empty, partial, capped or failed fetch is not a board read, so it stamps;
 *   2. the board's active rows are read in full, paged (see readActiveBoardRows);
 *   3. the destructive guard is the existing one: more than 5 active rows and under half of them returned means the
 *      board is mid-outage, not emptied, so it stamps and expires nothing;
 *   4. the jobs the board no longer lists are closed, skipping any whose last_seen_at is at or after this fetch,
 *      because a later run wrote those;
 *   5. only then is the board row written. The order matters: the row is what cleanup reads to decide a board is
 *      live, so it must never exist for a board whose expiry did not land;
 *   6. collected ids that are not among the board's active rows are stamped the old way - they are the rows this
 *      board row cannot speak for (another run closed them, or they moved identity).
 *
 * A board that ends up stamped here is handed back to the caller, which runs the old expiry path on it. That is why
 * 'stamp' is not "did nothing": it is "this board is judged exactly as it was before the change".
 */
export async function applyBoardSeen(supabase: any, entry: BoardSeenEntry): Promise<BoardSeenOutcome> {
  const { check, ids, stats, sourceName, fetchInstant } = entry;
  const plan = boardSeenPlanFor(entry);

  const stamp = async (reason: string): Promise<BoardSeenOutcome> => {
    if (ids.length > 0) {
      const touchError = await touchUnchangedLastSeen(
        supabase,
        ids,
        stats,
        UPDATE_RETRY_DELAY_MS,
        UNCHANGED_TOUCH_CHUNK,
        sourceName,
        fetchInstant
      );
      if (touchError) console.warn(`   \u26a0\ufe0f [Board Seen] ${sourceName}: fallback stamp failed: ${touchError}`);
    }
    return { mode: 'stamp', reason };
  };

  // Narrowed once, here, so the board-row write cannot be handed a null source id: the plan proves it non-null but
  // that proof lives in another object, and the compiler cannot carry it across. This branch is also the residual
  // case named in the patch body, made explicit.
  const sourceId = check.sourceId;
  if (!sourceId) return stamp('no canonical source id');
  if (!plan.write) return stamp(plan.reason);

  // The shield-only and complete-but-empty boards: one row, no active-row read, no expiry, no per-job write.
  if (!plan.expire) {
    const written = await writeBoardSeenRow(supabase, sourceId, fetchInstant, plan.jobCount);
    if (!written.ok) return stamp(written.reason);
    return { mode: 'board', expired: 0, boardRows: 1 };
  }

  let active: Array<{ id: string; source_job_id: string | null; last_seen_at: string | null }>;
  try {
    active = await readActiveBoardRows(supabase, sourceId);
  } catch (err: any) {
    return stamp(`active rows unreadable (${err?.message || err})`);
  }

  if (active.length > 5 && check.returned.size < active.length * 0.5) {
    console.warn(
      `   \u26a0\ufe0f [Destructive Safety] ${check.atsType}/${check.target}: returned ${check.returned.size} jobs vs ` +
        `${active.length} active in DB (>50% drop). Stamping jobs and expiring nothing.`
    );
    return stamp('more than half the board vanished');
  }

  const gone = active
    .filter((row) => !check.returned.has(row.source_job_id || ''))
    .filter((row) => !row.last_seen_at || row.last_seen_at < fetchInstant)
    .map((row) => row.id);
  const expiry = await expireJobIds(supabase, gone);
  if (expiry.error) return stamp(`expiry failed (${expiry.error})`);

  const boardWritten = await writeBoardSeenRow(supabase, sourceId, fetchInstant, check.returned.size);
  if (!boardWritten.ok) return stamp(boardWritten.reason);

  // The collected ids this board row cannot speak for. Normally empty: they came from the board's own lookup.
  const activeIds = new Set(active.map((row) => row.id));
  const orphans = ids.filter((id) => !activeIds.has(id));
  if (orphans.length > 0) {
    const touchError = await touchUnchangedLastSeen(
      supabase,
      orphans,
      stats,
      UPDATE_RETRY_DELAY_MS,
      UNCHANGED_TOUCH_CHUNK,
      sourceName,
      fetchInstant
    );
    if (touchError) console.warn(`   \u26a0\ufe0f [Board Seen] ${sourceName}: ${orphans.length} orphan stamp(s) failed: ${touchError}`);
  }

  if (expiry.expired > 0) {
    console.log(
      `   \ud83d\udc89 Board Seen: ${check.atsType}/${check.target} expired ${expiry.expired} job(s) the board no longer lists, ` +
        `and wrote one row instead of ${ids.length} stamp(s).`
    );
  }
  return { mode: 'board', expired: expiry.expired, boardRows: 1 };
}

/**
 * Fallback for a schema without jobs.source_id: the previous per-board queries, unchanged in
 * behaviour. Not used once the column exists.
 */
export async function expireDisappearedLegacy(
  supabase: SupabaseClient,
  checks: DisappearanceCheck[]
): Promise<number> {
  let expired = 0;
  for (const check of checks) {
    if (check.skipReason) continue;
    if (!closeAllowedByVerdict(check.closeVerdict)) continue;
    try {
      const query = supabase.from('jobs').select('id, source_job_id').eq('source', check.atsType).eq('is_active', true);
      if (check.companyId) query.eq('company_id', check.companyId);
      else query.ilike('company', check.companyName);
      const { data: dbActiveJobs } = await query;
      if (!dbActiveJobs || dbActiveJobs.length === 0) continue;
      if (dbActiveJobs.length > 5 && check.returned.size < dbActiveJobs.length * 0.5) {
        console.warn(
          `   \u26a0\ufe0f [Destructive Safety] Anomaly detected: returned ${check.returned.size} jobs vs ${dbActiveJobs.length} active in DB (>50% drop). Preserving active jobs.`
        );
        continue;
      }
      const disappeared = (dbActiveJobs as { id: string; source_job_id: string | null }[])
        .filter((job) => !check.returned.has(job.source_job_id || ''))
        .map((job) => job.id);
      if (disappeared.length === 0) continue;
      const expiredAt = new Date().toISOString();
      const { error } = await supabase
        .from('jobs')
        .update({ is_active: false, status: 'expired', expires_at: expiredAt, ...expiryStamp(expiredAt) })
        .in('id', disappeared);
      if (!error) expired += disappeared.length;
    } catch (err: any) {
      recordDegradation('expiry', err);
    }
  }
  return expired;
}

// Load source configuration
function loadSourcesConfig(): SourceConfig[] {
  let configFile = 'config/sources.json';
  if (configCustom) {
    configFile = configCustom;
  } else if (isScheduledRun) {
    configFile = 'config/companies-scheduled.json';
  } else if (isSeedRun) {
    configFile = 'config/companies-seed.json';
  }
  const configPath = path.isAbsolute(configFile) ? configFile : path.resolve(__dirname, configFile);
  if (!fs.existsSync(configPath)) {
    // Fallback
    const fallbackPath = path.resolve(__dirname, 'config/sources.json');
    if (!fs.existsSync(fallbackPath)) {
      throw new Error(`Sources config file not found at ${configPath}`);
    }
    const raw = fs.readFileSync(fallbackPath, 'utf-8');
    return JSON.parse(raw).filter((s: SourceConfig) => s.enabled);
  }
  const raw = fs.readFileSync(configPath, 'utf-8');
  const sources: SourceConfig[] = JSON.parse(raw);
  return sources.filter((s) => s.enabled);
}

/**
 * Validates whether a normalized job meets minimum ingestion criteria.
 */
function isValidJob(job: NormalizedJob, sourceLabel = 'unknown'): boolean {
  if (!job.title || job.title.trim().length === 0) return false;
  // A title that is only a board's requisition number ("2026-4471", "REQ-8842") is not a title. The rule and its
  // arithmetic live in src/lib/ingest/identifierTitle.ts. It runs on the title exactly as the adapter delivered it,
  // before anything below normalises the string, so the counts in that file describe this call site.
  if (isIdentifierTitle(job.title)) {
    noteIdentifierTitleReject(job.title, sourceLabel);
    return false;
  }
  // An employer's own test posting ("Test Job - Do Not Delete") is a real board entry that a reader can land on.
  // Narrow by design: see src/lib/ingest/testPostingTitle.ts for the three patterns and the fourth one that was
  // rejected because it matched real copywriting titles.
  if (isTestPostingTitle(job.title)) return false;
  if (!job.company || job.company.trim().length === 0) return false;
  if (!job.apply_url || !job.apply_url.startsWith('http')) return false;
  return true;
}

/**
 * Main Ingestion Pipeline Runner
 */
/** Races a source fetch against a timer; always clears the timer. Rejects with "Timeout after Ns processing <name>". */
export async function fetchWithTimeout<T>(fetchFn: () => Promise<T>, timeoutMs: number, sourceName: string): Promise<T> {
  let timeoutId: NodeJS.Timeout | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error(`Timeout after ${Math.round(timeoutMs / 1000)}s processing ${sourceName}`)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([fetchFn(), timeoutPromise]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * Rows already stored for one source, for an adapter that can reuse a detail instead of refetching it.
 * Bounded and best-effort: a failed preload leaves the adapter on its old path rather than failing a fetch.
 *
 * The window is not a literal here any more (22 Dec 2026): it is the one number in scripts/config/ingest-windows.json,
 * read through scripts/utils/ingestWindows.ts, and scripts/scraper/ingest_windows.py reads the same file for the
 * Python set-diff's own skip. Two windows is how a detail gets fetched twice: the reader reuses rows the writer had
 * just decided were stale, or refetches rows the writer had just stamped.
 */

// The client is a parameter, not a module global: it is created inside main(), so a bare reference here
// compiled to a ReferenceError at runtime and the surrounding catch turned it into a warning that
// silently disabled detail reuse.
/** How many stored details in a hundred are deliberately refetched on each visit. */
export const DETAIL_REFRESH_PERCENT = 10;

/**
 * The per-visit salt for the freshness refresh: one value per run, so each run refreshes a different tenth.
 *
 * The cycle id is the run's own identity (--cycle-id, set by every workflow). A run without one falls back to the UTC
 * hour, which is the run cadence. A constant here would refresh the same tenth on every run, which is worse than no
 * refresh: nine tenths of the corpus would never be re-read.
 */
export function detailRefreshSalt(now: number = Date.now()): string {
  const cycle = (process.env.CYCLE_ID || process.env.GITHUB_RUN_ID || '').trim();
  return cycle || `hour-${Math.floor(now / 3_600_000)}`;
}

/**
 * Whether this visit refreshes a stored detail instead of reusing it, by hash(job_id, salt).
 *
 * FNV-1a over "salt:jobId", so the answer is stable inside a run, different between runs, and covers every job after
 * about ten visits. The reuse window on its own would serve the body we stored the first time forever; this is the
 * only thing that picks up an edited posting.
 */
export function shouldRefreshDetail(jobId: string, salt: string, percent: number = DETAIL_REFRESH_PERCENT): boolean {
  const text = `${salt}:${jobId}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100 < percent;
}

export interface KnownJobPreloadCapabilities {
  /** The jobs table has source_id, so a board's rows can be looked up by canonical source id. */
  sourceIdColumn: boolean;
  /** job_descriptions exists, so a stored body lives there rather than on jobs.description. */
  jobDescriptionsTable: boolean;
  /**
   * The board was read inside the shared reuse window, so its active rows are the rows this fetch will see.
   *
   * With board-seen on, an unchanged row's last_seen_at stops moving, so filtering the preload on last_seen_at would
   * return nothing for a board read an hour ago and every detail would be fetched again - the change would save
   * writes and pay for them in fetches. is_active is the right filter in that case: the board was read inside the
   * window, so its active rows are current by the board's own record.
   */
  boardSeenReuse?: boolean;
}

export async function loadKnownJobsForSource(
  supabase: SupabaseClient,
  source: SourceConfig,
  caps: KnownJobPreloadCapabilities
): Promise<{ known: Map<string, KnownJob>; degraded: string | null; refreshed: number }> {
  const known = new Map<string, KnownJob>();
  let refreshed = 0;
  // legacy schema: no reliable per-target key, so no reuse. Not a degradation - nothing was promised.
  if (!caps.sourceIdColumn) return { known, degraded: null, refreshed: 0 };
  const since = new Date(Date.now() - detailReuseWindowMs()).toISOString();
  try {
    // `description` is read from job_descriptions, not from jobs: since the description offload, the
    // ingest never writes jobs.description (see the offload branch below), so this preload read null
    // for every row and detail reuse was dead - SmartRecruiters refetched up to 50 details per board
    // per run, every run. This is a fix, not a refactor.
    const preload = supabase
      .from('jobs')
      .select('id, source_job_id, salary_min, salary_max, currency, salary_period, salary_text, posted_at')
      .eq('source_id', buildSourceId(source.type, source.target));
    // Board seen inside the window: its active rows are current even though their stamps are not (see
    // KnownJobPreloadCapabilities.boardSeenReuse). Otherwise the old rule stands, unchanged.
    const { data, error } = await (caps.boardSeenReuse ? preload.eq('is_active', true) : preload.gte('last_seen_at', since)).limit(2000);
    if (error) {
      const why = `known-job preload failed (${error.message})`;
      console.warn(`   ⚠️ [Detail Reuse] ${source.name}: ${why}; fetching every detail.`);
      return { known, degraded: why, refreshed: 0 };
    }
    const rows = (data || []) as Array<{ id: string; source_job_id: string | null } & KnownJob>;
    const descriptionByJobId = new Map<string, string | null>();
    if (caps.jobDescriptionsTable) {
      const ids = rows.map((r) => r.id).filter((id): id is string => !!id);
      // Chunked: a single `in` list of 2,000 UUIDs is a ~74KB URL and PostgREST rejects it.
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { data: descRows, error: descErr } = await supabase
          .from('job_descriptions')
          .select('job_id, description_text')
          .in('job_id', chunk);
        if (descErr) {
          const why = `known-job description preload failed (${descErr.message})`;
          console.warn(`   ⚠️ [Detail Reuse] ${source.name}: ${why}; fetching every detail.`);
          return { known, degraded: why, refreshed: 0 };
        }
        for (const d of (descRows || []) as Array<{ job_id: string; description_text: string | null }>) {
          descriptionByJobId.set(d.job_id, d.description_text);
        }
      }
    }
    // Freshness refresh (23 Dec 2026): about one stored detail in ten is withheld from reuse on each visit, so the
    // adapter fetches that posting again. Without it the reuse window serves the first body we ever stored, forever,
    // and an edited posting is never re-read.
    //
    // Marked, not dropped (23 Dec, design review): a dropped row is indistinguishable from a posting the feed has never
    // seen, so it sorted FIRST and spent the budget before a row that has no body at all. The row stays in the map with
    // `refresh: true`, which makes it un-reusable and sorts it last: the stored body is still there, so re-reading it
    // is the only work in this pass that can be deferred at no cost.
    const salt = detailRefreshSalt();
    for (const row of rows) {
      if (!row.source_job_id) continue;
      const refresh = shouldRefreshDetail(row.id, salt);
      if (refresh) refreshed += 1;
      const { id, ...rest } = row;
      known.set(row.source_job_id, { ...rest, description: descriptionByJobId.get(id) ?? null, ...(refresh ? { refresh: true } : {}) } as KnownJob);
    }
  } catch (err) {
    // Counted, not swallowed: a feature that turned itself off must not leave the run looking green.
    const why = `known-job preload threw (${err instanceof Error ? err.message : String(err)})`;
    console.warn(`   ⚠️ [Detail Reuse] ${source.name}: ${why}; fetching every detail.`);
    return { known, degraded: why, refreshed: 0 };
  }
  return { known, degraded: null, refreshed };
}

/**
 * Load a board's stored rows and record the degradation if the preload could not run.
 *
 * The two halves are deliberately one call: when they were separate, deleting the reporting line left
 * every test green while detail reuse silently fell back to fetching everything.
 */
export async function preloadKnownJobs(
  supabase: SupabaseClient,
  source: SourceConfig,
  stats: SourceStats
): Promise<Map<string, KnownJob>> {
  // Board-seen on: the board's own row says when it was last read, and that is the fact the reuse window is about once
  // unchanged rows stop being stamped. Read before the preload because the preload's filter depends on it.
  const boardSeenReuse = ingestFlagOn(process.env[INGEST_BOARD_SEEN_FLAG])
    ? await boardSeenWithinWindow(supabase, buildSourceId(source.type, source.target))
    : false;
  const { known, degraded, refreshed } = await loadKnownJobsForSource(supabase, source, {
    sourceIdColumn: hasSourceIdColumn,
    jobDescriptionsTable: hasJobDescriptionsTable,
    boardSeenReuse,
  });
  if (degraded) recordSourceFailure(stats, new Error(degraded));
  // The freshness refresh is a number in the run, not a silent subtraction from the reuse count: a stored detail that
  // was withheld is one the run will pay a request for, and the summary line says how many.
  if (refreshed > 0) stats.detailRefreshed = (stats.detailRefreshed ?? 0) + refreshed;
  return known;
}

/**
 * Whether this board was read inside the shared reuse window, from public.job_board_seen.
 *
 * Best effort, and false on any problem: false is the old behaviour (filter the preload on last_seen_at), so a failed
 * read costs a refetch, never a wrong reuse. One row by primary key, once per source per run.
 */
export async function boardSeenWithinWindow(supabase: SupabaseClient, sourceId: string): Promise<boolean> {
  if (!hasBoardSeenTable) return false;
  try {
    const { data, error } = await supabase.from('job_board_seen').select('seen_at').eq('source_id', sourceId).maybeSingle();
    if (error) return false;
    const seenAt = (data as { seen_at?: string | null } | null)?.seen_at;
    if (!seenAt) return false;
    const at = Date.parse(seenAt);
    return Number.isFinite(at) && Date.now() - at <= detailReuseWindowMs();
  } catch {
    return false;
  }
}

/**
 * One adapter fetch raced against the per-source timeout. The flag-OFF path and each self-heal attempt both go through here.
 *
 * An adapter that skips the detail request for a posting whose body is stored sends no body, or the list's snippet. The
 * preload already holds the stored body, so the posting is given that one back. Without it an ordinary visit wrote null over
 * the years of experience that the posting states, and the years filter reads those columns.
 */
export async function fetchRawJobsRaced(adapter: { fetchJobs: (s: SourceConfig, c: FetchContext) => Promise<NormalizedJob[]> }, source: SourceConfig, fetchCtx: FetchContext): Promise<NormalizedJob[]> {
  const rawJobs = await fetchWithTimeout(() => adapter.fetchJobs(source, fetchCtx), getSourceTimeoutMs(source), source.name);
  for (const job of rawJobs) {
    const held = fetchCtx.knownJobs?.get(job.source_job_id ?? '')?.description;
    if (!isStubDescription(held) && isStubDescription(job.description)) Object.assign(job, { description: held, descriptionFull: null });
  }
  return rawJobs;
}

/** A source-level failure (timeout, network, adapter error) is ONE warning, never N failed jobs. */
/**
 * The fetch context every source is fetched with.
 *
 * The preload lives here rather than inline in main() so a test can drive the path production takes:
 * an adapter that declares preloadsKnownJobs gets its stored rows, and a preload that fails lands on
 * the source as a warning instead of quietly turning detail reuse off.
 */
/** The cursor row each fetch context was planned from, so the visit's end can write the next one. */
const cursorRowByContext = new WeakMap<FetchContext, BoardCursorRow | null>();
export function boardCursorKey(source: SourceConfig): { source_type: string; board: string } {
  return { source_type: source.type, board: String(source.target ?? '').trim().toLowerCase() };
}

/**
 * After a cursor visit: write where the next visit starts (26 Dec 2026). The stitched verdict, when a pass ends, is
 * logged and stored on the row, never handed to the close path - see src/lib/ingestion/boardCursor.ts for why.
 */
export async function recordCursorVisit(
  supabase: SupabaseClient,
  source: SourceConfig,
  fetchCtx: FetchContext,
  visitStartedAt: string,
  nowIso: string = new Date().toISOString()
): Promise<void> {
  const visit = fetchCtx.report?.cursor;
  if (!visit || !cursorRowByContext.has(fetchCtx)) return;
  const { row, passVerdict } = nextCursorRow(cursorRowByContext.get(fetchCtx) ?? null, boardCursorKey(source), visit, visitStartedAt, nowIso);
  const saved = await saveBoardCursor(supabase as any, row);
  if (!saved) console.warn(`   [Board Cursor] ${source.name}: cursor not saved; the next visit starts from the last saved position`);
  if (passVerdict) console.log(`   [Board Cursor] ${source.name}: stitched pass ended (${passVerdict.reason}); recorded, closes nothing`);
}

export async function prepareFetchContext(
  adapter: { preloadsKnownJobs?: boolean; supportsCursor?: boolean },
  supabase: SupabaseClient | null,
  source: SourceConfig,
  stats: SourceStats
): Promise<FetchContext> {
  // The report object the adapters write their page accounting into. It has to exist before the fetch: seven
  // adapters ASSIGN `ctx.report = {...}` and work either way, but bamboohr, oracle and paylocity MUTATE
  // `ctx.report.pages.push(...)` and `ctx.report.reportedTotal = ...` behind an `if (ctx?.report)` guard, so with no
  // object they recorded nothing, silently. That is why 76% of ts board visits carry `total_unknown`: every one of
  // them fell through to the synthetic single-page fallback in buildSourceRunEvidence, and the adapters' careful page
  // accounting has never run in production.
  const fetchCtx: FetchContext = {
    timeoutMs: getSourceTimeoutMs(source),
    report: { pages: [], reportedTotal: null },
  };
  if (supabase && adapter.preloadsKnownJobs) {
    fetchCtx.knownJobs = await preloadKnownJobs(supabase, source, stats);
  }
  // Cursor boards (26 Dec 2026): off unless INGEST_BOARD_CURSOR_PAGES is a positive whole number and the adapter can
  // resume. A missing or unreadable cursor table reads the board whole, as today.
  const cursorPages = cursorPagesFromEnv(process.env.INGEST_BOARD_CURSOR_PAGES);
  if (supabase && adapter.supportsCursor && cursorPages !== null) {
    const row = await loadBoardCursor(supabase as any, boardCursorKey(source));
    if (row !== undefined) {
      fetchCtx.cursor = planCursorVisit(row, cursorPages);
      cursorRowByContext.set(fetchCtx, row);
    }
  }
  return fetchCtx;
}

/**
 * Keep the first per-row write failure's reason on the source.
 *
 * The count alone is not a diagnosis: 300 errors on four sources said nothing about why they failed, and the message
 * went to the console where the run's artifact never sees it. The first message is kept, not the last, so a cascade of
 * secondary failures cannot bury the cause.
 */
export function recordWriteError(stats: SourceStats, err: unknown): void {
  if (stats.writeErrorSample) return;
  const message =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : (err as { message?: string } | null | undefined)?.message;
  stats.writeErrorSample = (message && String(message).trim()) || 'write failed with no message';
}

export function recordSourceFailure(stats: SourceStats, err: unknown): void {
  stats.warnings = 1;
  stats.error = err instanceof Error ? err.message : String(err);
}

/**
 * One source's row in the report.
 *
 * `error` is the message a source-level failure or block collected. It is carried into the report because a message
 * that is recorded and never read is how thirteen blocked boards looked like thirteen dead ones for a day - and
 * because a failure report without its reason is not a failure report.
 */
export function reportSourceRow(row: SourceStats) {
  return {
    source_id: row.sourceId,
    name: row.sourceName,
    type: row.type,
    fetched: row.fetched,
    written: row.inserted + row.updated,
    unchanged: row.unchanged || 0,
    skipped: row.skipped,
    warnings: row.warnings || 0,
    errors: row.failed,
    // Contention is its own number (22 Dec): #3145 stopped a lock timeout from reaching `errors`, and a count that
    // lives only in the job log is a number nobody reads. Same reason `error` and `write_error_sample` sit beside it.
    contended: row.contended || 0,
    still_contended: row.stillContended || 0,
    // A deadlock is an ordering between two writers, not evidence about the source (25 Dec 2026): counted apart from
    // `errors` and `contended` for the same reason a lock timeout is. Reported here so a statement Postgres aborted as
    // the deadlock loser and the retry then wrote is visible in the artifact, not only in the run's log line.
    deadlock_retried: row.deadlockRetried || 0,
    // A block is its own state: it is not an error and it is not silence, and a reader needs to tell the three apart.
    blocked: row.blocked || 0,
    block_kind: row.blockKind ?? null,
    error: row.error ?? null,
    // A source that failed to write says so with its own reason, next to (not instead of) the source-level verdict.
    write_error_sample: row.writeErrorSample ?? null,
    // The page log and the reported total, per board (main, 25 Dec 2026). Without these a board that came back much
    // smaller is undiagnosable after the fact: the report shows a fetched/written/unchanged sum that adds up, and says
    // nothing about whether page 69 came back empty with HTTP 200.
    pages: row.pages ?? [],
    reportedTotal: row.reportedTotal ?? null,
    // The read verdict this board earned, so the run report and the run row both say which boards were whole.
    read_complete: row.readComplete ?? null,
    read_reason: row.readReason ?? null,
    ...changedColumnReport(row.changedColumns),
  };
}

/** True when the source was turned away by a bot challenge rather than failing on its own account. */
export function isBlockedError(err: unknown): boolean {
  return Boolean((err as { challenge?: boolean } | null)?.challenge);
}

/**
 * A block is not a failure. The board stays in rotation, nothing is counted against it, and the message is kept so
 * the report can say which board was blocked and why. Counting a challenge as a failure is how thirteen working
 * boards would eventually be disabled because Cloudflare had a bad week.
 */
export function recordSourceBlocked(stats: SourceStats, err: unknown): void {
  stats.blocked = 1;
  // The kind is how the block was recognised: declared by the site, or inferred from a cloudflare-fronted 403/503.
  const kind = (err as { blockKind?: 'declared' | 'inferred' } | null)?.blockKind;
  stats.blockKind = kind === 'declared' ? 'declared' : 'inferred';
  stats.error = err instanceof Error ? err.message : String(err);
}

/**
 * Record what happened to a source, in one place, so "blocked" cannot quietly become "failed" again.
 *
 * A challenge is a block: no warning, no failed job, and nothing counted against the board. Everything else is a
 * failure, unchanged. The catch in the run loop calls this and nothing else, so a cell can assert the decision
 * without standing up a whole ingest run.
 */
export function recordSourceOutcome(stats: SourceStats, err: unknown): 'blocked' | 'failed' {
  if (isBlockedError(err)) {
    recordSourceBlocked(stats, err);
    return 'blocked';
  }
  if (err instanceof UnreadableBodyError) recordDegradation('unreadable board', err);
  recordSourceFailure(stats, err);
  return 'failed';
}

/**
 * Whether this source counts toward the disable-after-three-consecutive-failures rule.
 *
 * A blocked board must not: the block is the outside world refusing us, and letting it count is how a working board
 * gets deleted after a bad week at a CDN.
 */
export function shouldCountBoardFailure(stats: Pick<SourceStats, 'blocked'>): boolean {
  return !stats.blocked;
}

/**
 * The three ways a board can produce nothing, kept apart for the report.
 *
 * A block is the outside world refusing us; a failure is something going wrong; silence is a board that ran and had
 * no rows. A row must land in exactly one of them - a blocked board appearing under Failed as well is the bug this
 * exists to prevent.
 */
/** One board's block, as the next visit will read it back out of the run row. */
export interface BlockedMemoryEntry {
  name: string;
  type: string;
  kind: 'declared' | 'inferred';
  message: string;
  /** ISO instant the block was first seen, carried forward across visits while the block persists. */
  firstSeen: string;
}

const LONG_BLOCK_MS = 24 * 60 * 60 * 1000;

/**
 * Which blocked boards are long-blocked, which are inferred and persisting, and whether we had anything to compare to.
 *
 * `previous` is the block list from the last visit to this shard, or null when there is none - a first visit after a
 * prune, or a shard that has not run since this landed. Null is not the same as empty: with no history the report says
 * it had nothing to compare and claims nothing, rather than implying a board is newly blocked or not long-blocked.
 *
 * `inferredPersisting` is separate on purpose. A `declared` block is the site saying so; an `inferred` one is us
 * guessing from a cloudflare-fronted 403, and a guess that survives several visits is the case worth a person's look.
 */
export function classifyBlocked(
  rows: Array<{ name: string; type: string; blocked?: number; block_kind?: string | null; error?: string | null }>,
  previous: BlockedMemoryEntry[] | null,
  now: Date = new Date()
): { current: BlockedMemoryEntry[]; long: BlockedMemoryEntry[]; inferredPersisting: BlockedMemoryEntry[]; noMemory: boolean } {
  const priorByName = new Map((previous ?? []).map((entry) => [entry.name, entry]));
  const current: BlockedMemoryEntry[] = rows
    .filter((row) => (row.blocked || 0) > 0)
    .map((row) => {
      const kind = row.block_kind === 'declared' ? 'declared' : 'inferred';
      const prior = priorByName.get(row.name);
      return { name: row.name, type: row.type, kind, message: row.error || '', firstSeen: prior?.firstSeen ?? now.toISOString() };
    });
  const hasMemory = previous !== null;
  const long = hasMemory ? current.filter((entry) => now.getTime() - Date.parse(entry.firstSeen) > LONG_BLOCK_MS) : [];
  const inferredPersisting = hasMemory
    ? current.filter((entry) => entry.kind === 'inferred' && priorByName.has(entry.name))
    : [];
  return { current, long, inferredPersisting, noMemory: !hasMemory };
}

export function partitionReportRows<T extends { fetched: number; blocked?: number; errors: number }>(
  rows: T[]
): { blocked: T[]; failed: T[]; silent: T[] } {
  return {
    blocked: rows.filter((row) => (row.blocked || 0) > 0),
    failed: rows.filter((row) => (row.errors || 0) > 0 && !(row.blocked || 0)),
    silent: rows.filter((row) => row.fetched === 0 && !(row.blocked || 0) && !(row.errors || 0)),
  };
}

/**
 * True only when Postgres itself names the violated constraint as jobs_apply_url_unique:
 * the driver-provided constraint field when present, otherwise the quoted constraint name
 * anchored in the Postgres message. The details payload (row data) is never inspected: a 23505
 * on another constraint can echo the string "jobs_apply_url_unique" inside its row values.
 */
function isApplyUrlUniqueViolation(err: { message?: string; constraint?: string }): boolean {
  if (typeof err.constraint === 'string' && err.constraint.length > 0) {
    return err.constraint === 'jobs_apply_url_unique';
  }
  const quoted = typeof err.message === 'string'
    ? err.message.match(/violates unique constraint "([^"]+)"/)
    : null;
  return quoted?.[1] === 'jobs_apply_url_unique';
}

/**
 * Per-row insert failure. The existing-row lookup is identity-scoped, so a jobs_apply_url_unique
 * conflict means another source_job_id already owns this apply_url: skip it, don't fail the shard.
 * Every other write error still counts as a real failure.
 */
export function recordInsertFailure(
  stats: SourceStats,
  item: { source_job_id?: string; apply_url?: string },
  err: { code?: string; message?: string; details?: string; constraint?: string } | null | undefined
): void {
  if (err?.code === '23505' && isApplyUrlUniqueViolation(err)) {
    stats.duplicateSkipped = (stats.duplicateSkipped || 0) + 1;
    console.log(`   ↷ [Duplicate Skipped] ${stats.sourceName}: ${item.source_job_id} apply_url already owned by another job: ${item.apply_url}`);
    return;
  }
  stats.failed++;
  stats.failedStatements = (stats.failedStatements || 0) + 1;
  recordWriteError(stats, err?.message ?? err);
  console.warn(`   ⚠️ [Write Error] ${stats.sourceName}: insert of ${item.source_job_id} failed: ${err?.message}`);
}

/**
 * Whether this run may run the unseen/expiry check. Only a source crossing its write-error budget
 * costs the run its expiry: `totalFailed` also counts the failures the budget deliberately tolerates,
 * so it must not gate this, or one tolerated row would turn expiry off for every healthy source too.
 */
/**
 * Whether this run may run the cleanup/expiry phase at all.
 *
 * Operator-scoped runs (--source, --limit, --offset, --per-source) do not: they looked at a slice, and the expiry
 * rules judge the whole corpus. On 13 Dec 2026 a single-source diagnostic run expired 1,000 jobs corpus-wide and
 * purged 119 that way, because only the unseen rule was gated and the other two rules ran regardless - and because
 * the ATS preservation guard is itself switched off by skipUnseenCheck, rows a full run would have protected were
 * expired. A run that did not look at the corpus cannot judge the corpus.
 *
 * Sharded runs are NOT operator-scoped: a shard cycle covers every source, and that is the shape production uses.
 */
export function shouldRunCleanupPhase(input: {
  isSkipCleanup: boolean;
  sourceFilter: string | null;
  maxSourcesLimit: number | null;
  offset: number;
  maxPerSource: number | null;
}): boolean {
  if (input.isSkipCleanup) return false;
  const operatorScoped = Boolean(input.sourceFilter)
    || input.maxSourcesLimit !== null
    || input.offset > 0
    || input.maxPerSource !== null;
  return !operatorScoped;
}

export function isFullRunForExpiry(input: {
  isSeedRun: boolean;
  isShardedRun: boolean;
  sourceFilter: string | null;
  maxSourcesLimit: number | null;
  offset: number;
  maxPerSource: number | null;
  summary: Pick<IngestionRunSummary, 'writeErrorBudgetExceeded'>;
}): boolean {
  return (
    !input.isSeedRun &&
    !input.isShardedRun &&
    !input.sourceFilter &&
    !input.maxSourcesLimit &&
    !input.offset &&
    !input.maxPerSource &&
    input.summary.writeErrorBudgetExceeded !== true
  );
}

/**
 * Failed writes one source may carry before the run counts as failed: 1% of that source's rows
 * in the run, with a floor of one row so a tiny source is not failed by its single bad write.
 * Per source, not per shard: a shard carries several sources and one bad source must not buy
 * the others' errors.
 */
export function writeErrorBudget(rowsInSource: number): number {
  return Math.max(1, Math.floor(rowsInSource * 0.01));
}

/**
 * Retry the rows a lock timeout left unwritten, once, after the source loop (21 Dec).
 *
 * A lock timeout is our own contention: the overlapping cohort that held the row has usually finished by the time the
 * shard has walked its slice, which makes the end of the shard the cheapest moment to try again. Three limits, because
 * "retry at the end" can quietly become a second full pass:
 *
 *   - once: a row still contended here is left, recorded in `contended`, and never re-queued;
 *   - the same accounting: a contended row that fails for a real reason on the retry is a genuine failure, counted in
 *     `failed` and `failedStatements`, so the split cannot become a way to hide bad rows;
 *   - reported per source, so a shard that failed on contention reads differently from one that failed on data.
 */
export async function retryContendedUpdates(
  supabase: any,
  summary: IngestionRunSummary,
  opts: { hasJobDescriptionsTable: boolean; fetchInstant?: string }
): Promise<void> {
  for (const stats of summary.sources) {
    const rows = stats.contendedRows;
    if (!rows || rows.length === 0) continue;
    stats.contendedRows = [];
    const beforeUpdated = stats.updated;
    const beforeFailed = stats.failed;
    const beforeStatements = stats.failedStatements || 0;
    const beforeStillContended = stats.stillContended || 0;
    try {
      await updateExistingJobs(
        supabase,
        rows as any,
        stats,
        opts.hasJobDescriptionsTable,
        UPDATE_RETRY_DELAY_MS,
        5,
        opts.fetchInstant,
        true
      );
    } catch (err: any) {
      console.warn(`   \u26a0\ufe0f [Write Contention] ${stats.sourceName}: retry pass threw: ${err?.message || err}`);
    }
    const stillContended = (stats.stillContended || 0) - beforeStillContended;
    console.log(
      `   \u{1F501} [Write Contention] ${stats.sourceName}: ${rows.length} contended row(s) retried after the source loop - ` +
        `${stats.updated - beforeUpdated} written, ${stats.failed - beforeFailed} failed, ` +
        `${beforeStatements === (stats.failedStatements || 0) ? "no new failed statements" : `${(stats.failedStatements || 0) - beforeStatements} new failed statement(s)`}` +
        `${stillContended > 0 ? `, ${stillContended} still contended and left` : ""}`
    );
  }
}

/**
 * The row count a source's write-error budget is computed from.
 *
 * Heartbeats are writes: a source whose rows are all unchanged still issues one heartbeat statement
 * per 50 rows. Leaving them out judges such a source on the rows it inserted and updated - which is
 * zero when nothing changed - and gives it a budget of max(1, floor(0 * 0.01)) = 1. One failed
 * heartbeat chunk is 50 rows, so the first transient timeout would fail the shard on the very path
 * that now carries almost every row. Counting them keeps the tolerance the source had before change
 * detection existed, when those same rows were full-row updates.
 */
export function rowsInSourceForBudget(
  stats: Pick<SourceStats, 'inserted' | 'updated' | 'skipped' | 'failed'> & { unchanged?: number; failedUnchanged?: number }
): number {
  // Each row once. A row that failed its heartbeat is already inside `unchanged`, and adding it again grows the
  // budget by exactly the failure volume: at 5,000 unchanged rows failing every chunk, the doubled count gives a
  // budget of 100 against 100 failed statements, and total failure reads as exactly tolerated.
  const failedRowsNotElsewhere = Math.max(0, stats.failed - (stats.failedUnchanged || 0));
  return stats.inserted + stats.updated + (stats.unchanged || 0) + stats.skipped + failedRowsNotElsewhere;
}

/**
 * Only a source crossing its write-error budget fails a shard. Source warnings do not, and
 * neither does a single failed row that stayed inside the budget: one slow statement must not
 * cost a shard its whole ingest.
 */
export function shouldFailShard(summary: Pick<IngestionRunSummary, 'totalFailed' | 'writeErrorBudgetExceeded'>): boolean {
  return summary.writeErrorBudgetExceeded === true;
}

/** What the per-source budget says about one source, in the numbers it was decided on. */
export interface WriteErrorBudgetVerdict {
  rowsInSource: number;
  budget: number;
  failedStatements: number;
  failedRows: number;
  exceeded: boolean;
}

/**
 * The per-source budget decision, in one place.
 *
 * Judged on failed statements, not on the rows a failed statement carried: one contended 50-id heartbeat chunk is
 * one failure, and charging its fifty rows is what turned a lock race into a failed shard. It lives here rather than
 * inline in the loop so a test calls the same function the shard calls; a test that reimplements the comparison can
 * stay green while the production line changes underneath it.
 */
export function evaluateWriteErrorBudget(
  stats: Pick<SourceStats, 'inserted' | 'updated' | 'skipped' | 'failed'> & {
    unchanged?: number;
    failedUnchanged?: number;
    failedStatements?: number;
  }
): WriteErrorBudgetVerdict {
  const rowsInSource = rowsInSourceForBudget(stats);
  const budget = writeErrorBudget(rowsInSource);
  const failedStatements = stats.failedStatements ?? stats.failed;
  return { rowsInSource, budget, failedStatements, failedRows: stats.failed, exceeded: failedStatements > budget };
}

/**
 * What happened to the posting bodies this fetch paid a request for.
 *
 * A body that cost a detail GET and did not land - the row was a duplicate, the update failed, or the run cut the
 * board - is fetched again on the next visit. Counting it as "fetched" and stopping there is how a repeat cost stays
 * invisible: the number a reader needs is the one that was paid for and thrown away.
 */
export function countDetailBodies(
  fetchedIds: readonly string[],
  written: ReadonlySet<string>
): { fetched: number; landed: number; dropped: number } {
  const landed = fetchedIds.filter((id) => written.has(id)).length;
  return { fetched: fetchedIds.length, landed, dropped: fetchedIds.length - landed };
}

const UPDATE_RETRY_DELAY_MS = 500;

/**
 * Count a statement the write gate deferred.
 *
 * Deferred is not failed: the statement never ran, so nothing about the source's data is in question and it must not
 * spend the source's write-error budget. It is not silent either - the run summary says how many rows waited, because
 * a shard that quietly defers is a shard whose sources stop refreshing without anyone seeing it.
 */
function countDeferred(stats: SourceStats, rows: number): void {
  stats.deferredForGate = (stats.deferredForGate || 0) + rows;
}

/**
 * The heartbeat is the one write that runs for almost every row on every run, so its retry is bounded twice:
 * per call (this ladder) and per run (HEARTBEAT_MAX_RETRIES_PER_RUN).
 *
 * Where the tolerance stops, stated on the arithmetic rather than on the source's size. One failed chunk costs
 * `chunkSize` rows of the source's write-error budget, and the budget is max(1, floor(rows * 0.01)) over
 * rowsInSourceForBudget - which counts the unchanged rows AND the failed rows. So a source with n unchanged
 * rows and one dead 50-id chunk is judged on n + 50 rows: at n = 4,950 that is 5,000 rows, a budget of 50 and
 * 50 > 50 is false, so it is tolerated; at n = 4,949 it is 4,999 rows, a budget of 49 and 50 > 49, so the
 * shard fails. The boundary is 4,950 unchanged rows, not 5,000 rows in the source, and the difference is the
 * 50 rows the dead chunk itself contributes. scripts/test-ingest-change-detection.ts pins both sides.
 *
 * A transient statement timeout here must not fail a shard; a genuine lookup failure still must.
 */
const HEARTBEAT_MAX_ATTEMPTS = 3;
const HEARTBEAT_MAX_RETRIES_PER_RUN = 20;

const isStatementTimeout = (e: any): boolean =>
  e?.code === "57014" || String(e?.code) === "57014" ||
  (typeof e?.message === "string" &&
    (e.message.includes("57014") || e.message.toLowerCase().includes("statement timeout")));

/**
 * A row lock another writer held. PostgREST's roles carry lock_timeout=5s, so a contended write comes back as
 * 55P03 "canceling statement due to lock timeout". 55P03 is not 57014, which is why the heartbeat and insert
 * paths never retried it, and why the update path retried it 500ms later - inside the same hold.
 */
const isLockTimeout = (e: any): boolean =>
  e?.code === "55P03" || String(e?.code) === "55P03" ||
  (typeof e?.message === "string" && e.message.toLowerCase().includes("lock timeout"));

/**
 * The retryable write errors. A slow statement and a row another writer held are both contention, and neither is
 * evidence about the source's data - which is the only thing a source's write-error budget is there to catch.
 */
const isRetryableWriteError = (e: any): boolean => isStatementTimeout(e) || isLockTimeout(e);

/**
 * A deadlock (40P01): Postgres aborted the loser of two statements walking the same rows in opposite order.
 *
 * Deliberately NOT part of `isRetryableWriteError`. A statement timeout and a held row are contention on one side and
 * are retried through the ladder; a deadlock is an ordering conflict that Postgres has already resolved, and it gets
 * one jittered retry at the call sites whose statement is idempotent - the batch upsert below. Owner, 25 Dec 2026.
 */
const isDeadlock = (e: any): boolean => isDeadlockError(e);

/**
 * How long to wait before retrying a lock timeout. The statement already waited the role's lock_timeout (5s)
 * before it failed, so a 500ms retry lands inside the same hold; this waits past the window instead.
 * Mutable so a test can drive the retry without spending the wait.
 */
export const lockRetry = { delayMs: 6000 };

/**
 * Delay before retrying `error` on `attempt`: the statement-timeout ladder, or past the lock window.
 * Exported so a test can pin the wait itself; the suite zeroes `lockRetry.delayMs` to run fast, which is exactly
 * why deleting the wait used to leave everything green.
 */
export const retryDelayFor = (error: any, attempt: number, retryDelayMs: number): number =>
  isLockTimeout(error) ? lockRetry.delayMs : retryDelayMs * (attempt + 1);

/**
 * How many attempts a retryable error gets. A statement timeout's ladder is cheap; a lock timeout's wait is six
 * seconds, so it gets one retry past the window and no more - a second failure is counted, and the statement-based
 * budget absorbs a single failed chunk rather than the shard paying minutes of sleeping for it.
 */
const maxAttemptsFor = (error: any): number => (isLockTimeout(error) ? 2 : HEARTBEAT_MAX_ATTEMPTS);

/** Per-run heartbeat retry budget, shared across sources: a bad minute of IO must not become a long shard. */
export const heartbeatRetryBudget = { remaining: HEARTBEAT_MAX_RETRIES_PER_RUN };
export function resetHeartbeatRetryBudget(): void {
  heartbeatRetryBudget.remaining = HEARTBEAT_MAX_RETRIES_PER_RUN;
}

/**
 * The exact payload an update writes, and therefore the exact payload a change decision compares.
 * Both callers share it so the two can never drift: an unknown source date means posted_at is not
 * written at all (it must not erase a known date), and discovered_at is insert-only (the daily
 * digest treats it as "new job" time).
 */
export function buildJobUpdatePayload(item: any, seenAt?: string): any {
  const updateItem = { ...item };
  // A re-fetch extends the expiry instead of leaving it at the source's date (22 Dec 2026). Before this the field was
  // written from the posting's own date by two adapters and by nobody else, so a posting still being listed but past
  // its stated date kept a past expiry - 4,895 active rows on 22 Dec, 83% of them seen in the last 48 hours - and
  // 747,766 had none at all. It can only move an expiry forward, so nothing a reader sees changes. The rule and the
  // window constant live in scripts/utils/expiresAt.ts.
  if (seenAt) {
    const extended = extendedExpiresAt(updateItem.expires_at ?? null, seenAt);
    if (extended) updateItem.expires_at = extended;
  }
  const sourcePostedAt = normalizeDate(item.posted_at);
  if (sourcePostedAt === null) delete updateItem.posted_at;
  else updateItem.posted_at = sourcePostedAt;
  // An unsupported or unobserved type is null on insert, but is not evidence to erase a stored type
  // on refresh (including when Rippling skips a detail it already fetched on an earlier run).
  if (updateItem.job_type === null) delete updateItem.job_type;
  delete updateItem.discovered_at;
  return updateItem;
}

/**
 * The old conflict key is available only on legacy schemas. Keep its existing date, discovery-date and
 * payload-shape gates. Within an otherwise eligible batch, only rows with a non-null type can use the
 * bulk upsert: PostgREST cannot express "keep the stored type" for a null in that payload.
 */
export async function upsertLegacyTypedJobs(
  supabase: any,
  jobsPayload: Array<Record<string, unknown>>,
  opts: { hasSourceIdColumn: boolean; hasVerifiedColumn: boolean },
): Promise<{
  written: number;
  rows: Array<{ id: string; source_job_id: string }>;
  // Undefined means fall back to the original batch (ineligible, all unknown, or failed bulk attempt).
  remainingIndexes?: number[];
}> {
  const fallback = { written: 0, rows: [] };
  if (opts.hasSourceIdColumn || opts.hasVerifiedColumn ||
      jobsPayload.some(item => item.posted_at === null) || !applicantKeysUniform(jobsPayload)) return fallback;

  const typed: Array<Record<string, unknown>> = [];
  const remainingIndexes: number[] = [];
  for (let i = 0; i < jobsPayload.length; i++) {
    const item = jobsPayload[i];
    if (item.job_type == null) remainingIndexes.push(i);
    else typed.push(item);
  }
  if (!typed.length) return fallback;
  const gated = await jobsWrite(
    () => supabase.from('jobs').upsert(typed, { onConflict: 'source,source_job_id' }).select('id, source_job_id'),
    { rows: typed.length }
  );
  // A deferred bulk upsert hands the batch back: the caller's identity path is gated too, so those rows are written
  // when the gate frees or deferred there and counted. Writing them here, outside the gate, is the thing it prevents.
  if (gated.status === 'deferred') return fallback;
  const { data, error } = gated.value;
  if (error) return fallback;
  return { written: typed.length, rows: data ?? [], remainingIndexes };
}

/** Unchanged rows are heartbeaten in batches of this many ids per statement. */
export const UNCHANGED_TOUCH_CHUNK = 50;

/**
 * How a per-source phase mark prints on the summary line: the offset in ms, or `na` when the source never reached
 * that step (a source with nothing to look up has no lookup, one whose rows all changed has no heartbeat touch).
 *
 * `na` is the point of it. A mark printed as 0 would read as "the lookup took no time" and quietly join the sources
 * that really did run one, which is how a phase gets reported as free when it never ran at all.
 */
export function formatPhaseMark(ms: number | null | undefined): string {
  return typeof ms === 'number' && Number.isFinite(ms) ? String(Math.max(0, Math.round(ms))) : 'na';
}

export interface PlannedUpdate {
  id: string;
  item: any;
  original: NormalizedJob;
  /** Compared columns that differ, for the run log. Empty is impossible: an empty diff is unchanged. */
  changedColumns?: string[];
  /** The stored row's compared columns, so the update can settle the body-derived ones once the stored body is read. */
  stored?: Record<string, unknown>;
}

export interface PlannedWrites {
  toInsert: any[];
  toUpdate: PlannedUpdate[];
  /** Existing rows whose compared content already matches: heartbeat only, never a full-row write. */
  unchanged: Array<{ id: string; item: any; original: NormalizedJob }>;
  /** Closed rows whose page is confirmed gone: listed, but not reopened (see isHeldDeadLink). Only last_seen_at moves. */
  heldDeadLinks: string[];
}

/** The stored columns isHeldDeadLink reads. They ride on the identity lookup and are never compared as content. */
export const DEAD_LINK_LOOKUP_COLUMNS = ['expiry_reason', 'apply_url'] as const;

/**
 * True for a closed row that must stay closed although the source still lists it (row 173, 1 Jan 2027).
 *
 * Being listed reopens a closed row, and that is right for every other reason. A dead link is the exception: an
 * employer's list page can go on linking a job whose own page answers 404, so each visit undid the dead-link pass. A
 * changed link is new evidence and reopens the row as before. The same link stays closed until the pass
 * (scripts/expire-dead-links.ts) sees the page answer and clears the reason.
 */
export function isHeldDeadLink(stored: Record<string, unknown> | undefined, incomingApplyUrl: unknown): boolean {
  return Boolean(
    stored && !isRowLive(stored) && stored.expiry_reason === DEAD_LINK_BUCKET &&
    stored.apply_url && stored.apply_url === incomingApplyUrl
  );
}

/**
 * The heartbeat for held rows. last_seen_at only, so the pass knows the job is still listed and worth asking for again;
 * not touchUnchangedLastSeen, which also moves expires_at into the future - a claim that a closed row is live.
 */
export async function touchHeldDeadLinks(supabase: any, ids: string[], seenAt: string): Promise<string | null> {
  for (let i = 0; i < ids.length; i += INGEST_DB_CHUNK) {
    const chunk = ids.slice(i, i + INGEST_DB_CHUNK);
    const write = await jobsWrite(
      () => supabase.from('jobs').update({ last_seen_at: seenAt }).in('id', chunk).lt('last_seen_at', seenAt),
      { rows: chunk.length }
    );
    // A deferred or failed stamp costs one visit's evidence that the job is listed, never the row, so it is not charged
    // to the source's write budget.
    if (write.status !== 'deferred' && write.value?.error) return write.value.error.message || String(write.value.error);
  }
  return null;
}

/** Written from a posting's title and body. The Python lane holds the same idea in scripts/scraper/engine.py. */
const BODY_DERIVED_COLUMNS = ['scoring_inputs', 'skills', 'top_keywords'] as const;

function withoutBodyDerivedColumns(item: any): any {
  const kept = { ...item };
  for (const col of BODY_DERIVED_COLUMNS) delete kept[col];
  return kept;
}

/**
 * The one condition for the three body-derived columns of a row that already exists (row 475): they are derived again
 * only when the stored body is replaced or the title changed. A visit that sends a stub, or no body, names none of them.
 *
 * The title counts because a skill named only in the title would otherwise be missed. A third reason is a new decision.
 * A column with no value (null, an empty list, an unreadable value) still gets its first one, but only from the text the
 * row holds. When a new title arrives with a stub, the values come from the stored body and never from the stub.
 *
 * `storedBody` undefined means it was not read: with a body in the visit the row passes, and updateExistingJobs settles
 * it once the stored bodies are read.
 */
export function settleBodyDerivedColumns(
  item: any,
  original: NormalizedJob,
  stored: Record<string, unknown>,
  storedBody: string | null | undefined
): any {
  const incoming = (original?.description ?? '').trim();
  const held = (storedBody ?? '').trim();
  if (shouldReplaceStoredBody(held, incoming)) return item;
  const titleChanged = diffJobFields(stored, item, ['title']).length > 0;
  const kept = withoutBodyDerivedColumns(item);
  if (incoming === held) {
    if (titleChanged) return item;
    const hasValue = (col: string) =>
      col === 'scoring_inputs' ? readScoringInputs(stored[col]) !== null : Array.isArray(stored[col]) && (stored[col] as unknown[]).length > 0;
    for (const col of BODY_DERIVED_COLUMNS) if (col in item && !hasValue(col)) kept[col] = item[col];
    return kept;
  }
  if (!titleChanged) return kept;
  const source = { ...original, title: item.title, description: held };
  const skills = rowSkillsForIngest(source);
  return {
    ...kept,
    ...('skills' in item ? { skills } : {}),
    ...('top_keywords' in item ? { top_keywords: extractTopKeywords(item.title, held, original.skills, 8) } : {}),
    ...(hasScoringInputsColumn ? scoringInputsForIngestRow({ ...source, skills }, item.category) : {}),
  };
}

/**
 * Splits one batch into insert / update / unchanged.
 *
 * Before this, every existing hit went to toUpdate, so a run that re-read 14,775 unchanged rows
 * wrote 14,775 full rows plus a job_descriptions upsert each (run 48929928832: 15,023 fetched,
 * 217 new, 14,775 updated). A row whose compared columns already hold the payload's values needs
 * no content write; it still needs its last_seen_at heartbeat, which touchUnchangedLastSeen does
 * in batches (cleanup.ts expires at 7 unseen days, purges at 14 - a skipped heartbeat would expire
 * a job that is still listed).
 *
 * A row that is not currently live is never unchanged: the write reactivates it (is_active: true,
 * status: 'active'), and that has to keep happening for a job cleanup expired but the source still
 * lists. A hit with no compared row (plain identity lookup) is also treated as changed, because
 * without the stored values nothing can be proven equal.
 */
export function planExistingWrites(
  jobsPayload: any[],
  batchChunk: NormalizedJob[],
  existing: Array<ExistingJobRef | undefined>,
  compareColumns: string[]
): PlannedWrites {
  const plan: PlannedWrites = { toInsert: [], toUpdate: [], unchanged: [], heldDeadLinks: [] };
  for (let i = 0; i < jobsPayload.length; i++) {
    const item = jobsPayload[i];
    const originalJob = batchChunk[i];
    const hit = existing[i];
    if (!hit) {
      plan.toInsert.push({ ...item, posted_at: postingDateNotAfter(item.posted_at, item.last_seen_at) });
      continue;
    }
    if (isHeldDeadLink(hit.row, item.apply_url)) {
      plan.heldDeadLinks.push(hit.id);
      continue;
    }
    // Keep the existing row's source so the legacy (source, source_job_id) key never collides.
    // The posting date is clamped against the stored row here, before anything is compared or
    // written: a re-stamp that would move it forward is dropped, so a row whose only difference
    // was that date plans as unchanged (a heartbeat) rather than as a content write.
    const clamped = clampPostingDate({ ...item, source: hit.source }, hit.row);
    const settled = hit.row ? settleBodyDerivedColumns(clamped, originalJob, hit.row, undefined) : clamped;
    // An absent country code keeps the stored one (29 Dec 2026), before the comparison, so a row whose only difference is
    // the code this fetch could not place compares as unchanged and is not written.
    const merged = hit.row ? keepStoredCountryCode(settled, hit.row) : settled;
    // Compare exactly what the update would write. A column the write leaves alone (posted_at on an
    // unknown source date, insert-only columns) can never justify a write, and a null value on a
    // defaulted column says nothing rather than "changed" (#1862).
    const updatePayload = buildJobUpdatePayload(merged);
    const row = hit.row;
    if (row && isRowLive(row)) {
      const columns = compareColumns.filter(
        (col) => col in updatePayload && !isUnstatedPayloadValue(col, updatePayload[col])
      );
      const changed = diffJobFields(row, updatePayload, columns);
      if (changed.length === 0) {
        plan.unchanged.push({ id: hit.id, item: merged, original: originalJob });
        continue;
      }
      plan.toUpdate.push({ id: hit.id, item: merged, original: originalJob, changedColumns: changed, stored: row });
      continue;
    }
    plan.toUpdate.push({ id: hit.id, item: merged, original: originalJob, changedColumns: ['not-live'], stored: row });
  }
  return plan;
}

/**
 * The heartbeat for unchanged rows: one statement per chunk of ids instead of a full-row write per
 * job. A failed touch counts against the source's write-error budget, because a row that was seen
 * and not heartbeaten is the one case where skipping the write could later expire a live job.
 */
export async function touchUnchangedLastSeen(
  supabase: any,
  ids: string[],
  stats: SourceStats,
  retryDelayMs: number = UPDATE_RETRY_DELAY_MS,
  chunkSize: number = UNCHANGED_TOUCH_CHUNK,
  sourceName: string = 'source',
  fetchInstant?: string
): Promise<string | null> {
  let firstError: string | null = null;
  // Row 46, the same rule as a content write: the heartbeat carries the instant this run fetched the source, and it
  // only ever moves last_seen_at FORWARD. An old run resuming late must not mark a row fresher than a newer run
  // already did, and it must never move the column backward either, because cleanup expires rows on how old it is.
  const touchedAt = fetchInstant ?? new Date().toISOString();
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    // Both halves, one inside the other: the run's write gate (#2954) decides whether a statement may run at all and
    // counts the rows it deferred, and row 46's forward-only guard stays on the statement itself, so the heartbeat
    // still never moves last_seen_at backward. Taking either side alone loses the other: the branch's bare doTouch()
    // drops the gate, and main's unguarded update lets an old run stamp a row fresher than a newer one.
    // expires_at rides with the heartbeat for the same reason last_seen_at does: a row the run saw is live now,
    // and a date frozen at the moment it once expired (or at first sight) is a claim the fetch just disproved.
    // Writing it here is what keeps a re-fetched posting's date in the future, so the column means something
    // a reader can enforce instead of a stale stamp nobody can act on.
    const doTouch = () =>
      supabase
        .from('jobs')
        .update({ last_seen_at: touchedAt, expires_at: expiresAtForFetch(touchedAt) })
        .in('id', chunk)
        .lt('last_seen_at', touchedAt);
    const firstTouch = await jobsWrite(doTouch, { rows: chunk.length });
    if (firstTouch.status === 'deferred') {
      countDeferred(stats, chunk.length);
      continue;
    }
    let { error } = firstTouch.value;
    // A slow statement and a row another writer held are both retried, inside the ladder and the run's budget:
    // a heartbeat that is slow is not a heartbeat that failed, and neither is one that lost a lock race.
    let attempts = 1;
    for (let attempt = 0; error && isRetryableWriteError(error) && attempt < maxAttemptsFor(error) - 1; attempt++) {
      if (heartbeatRetryBudget.remaining <= 0) {
        console.warn(`   \u26a0\ufe0f [Heartbeat Retry Cap] ${sourceName}: per-run heartbeat retry budget spent; `
          + `${chunk.length} row(s) were not heartbeaten and were not retried again.`);
        break;
      }
      heartbeatRetryBudget.remaining--;
      await new Promise((r) => setTimeout(r, retryDelayFor(error, attempt, retryDelayMs)));
      const retriedTouch = await jobsWrite(doTouch, { rows: chunk.length });
      if (retriedTouch.status === 'deferred') {
        // Not a failure: the chunk never ran. Counted as deferred rows and skipped, not charged to the budget.
        countDeferred(stats, chunk.length);
        attempts = -1;
        error = null;
        break;
      }
      ({ error } = retriedTouch.value);
      attempts++;
    }
    if (attempts === -1) continue;
    if (error) {
      // The rows are counted as un-heartbeaten, but the budget is judged on statements: one contended chunk is one
      // failure, not fifty. Charging the rows is what turned a lock race into a failed shard.
      stats.failed += chunk.length;
      stats.failedUnchanged = (stats.failedUnchanged || 0) + chunk.length;
      stats.failedStatements = (stats.failedStatements || 0) + 1;
      if (!firstError) firstError = `${error.message || String(error)} (after ${attempts} attempt(s))`;
      recordWriteError(stats, firstError);
    } else {
      stats.unchangedTouched = (stats.unchangedTouched || 0) + chunk.length;
    }
  }
  return firstError;
}

/**
 * Writes this chunk's new rows: one batch insert, retried once on a statement timeout, then a row-by-row fallback.
 *
 * Extracted from the ingest loop so a test can drive it, because the retry is the whole point: a timeout on a batch
 * of N rows otherwise falls straight into the fallback, where every row that also times out is counted, so one
 * transient statement can spend N rows of a budget sized at 1 percent (50 for a 5,000-row source) and fail the
 * shard that budget exists to protect. If the retry times out too, the fallback does what it is for: isolate the
 * rows that really are bad, each judged against the source's budget.
 */
/**
 * Derive `scoring_inputs` for rows whose body is already written but whose value is absent - or whose value was taken
 * from a much shorter body than the one now stored, which is the other half of the freeze rule.
 *
 * One update per affected row, and only for rows the caller could not settle at row-write time: a row whose stored
 * value can still stand is skipped here without a write, so the ordinary path costs nothing. A body under the floor is
 * skipped too - see scoringInputsForLateBody.
 */
async function fillMissingScoringInputs(
  supabase: any,
  candidates: Array<{ id: string; existing: unknown; original?: NormalizedJob | undefined }>
): Promise<void> {
  for (const c of candidates) {
    const original = c.original;
    if (!original) continue;
    // Ask the shared rule before doing any work: a row that can still stand on its stored value, or whose body cannot
    // state a requirement, must cost nothing here - not even the title-only skills extraction.
    // Derive from the extraction-length body, not the 4,000-character stored one: a qualification listed past
    // the storage cap is still a stated requirement. Absent descriptionFull, this is exactly today's behaviour.
    const extractionBody = (original.descriptionFull ?? original.description ?? '').trim();
    if (!needsScoringInputsDerivation(c.existing, extractionBody.length)) continue;
    const write = scoringInputsForLateBody(c.existing, {
      title: original.title,
      description: extractionBody || undefined,
      skills: rowSkillsForIngest(original),
      category: original.category ?? undefined,
    });
    if (!write.scoring_inputs) continue;
    const filled = await jobsWrite(
      () => supabase.from('jobs').update({ scoring_inputs: write.scoring_inputs }).eq('id', c.id),
      { rows: 1 }
    );
    // A deferred fill is not lost: the value is derived from the stored body, and the next visit derives it again.
    if (filled.status === 'deferred') continue;
    const { error } = filled.value;
    if (error) console.error(`   scoring_inputs fill failed for ${c.id}: ${error.message}`);
  }
}

export async function insertNewJobs(
  supabase: any,
  toInsert: any[],
  stats: SourceStats,
  opts: { hasJobDescriptionsTable: boolean; batchChunk: NormalizedJob[]; retryDelayMs?: number; sourceName?: string }
): Promise<void> {
  if (toInsert.length === 0) return;
  const hasJobDescriptionsTable = opts.hasJobDescriptionsTable;
  const batchChunk = opts.batchChunk;
  const retryDelayMs = opts.retryDelayMs ?? UPDATE_RETRY_DELAY_MS;
  // Drop the rows another identity already owns before the insert, in one lookup. Without this a single
  // jobs_apply_url_unique conflict sends the whole batch to the row-by-row fallback below, which costs a round trip
  // per row to discover what one query answers for the batch. (main, kept when the insert moved into this function.)
  const ownedApplyUrls = await findOwnedApplyUrls(supabase, toInsert.map((r: any) => r.apply_url));
  if (ownedApplyUrls.size > 0) {
    const kept = toInsert.filter((r: any) => !r.apply_url || !ownedApplyUrls.has(r.apply_url));
    const dropped = toInsert.length - kept.length;
    if (dropped > 0) {
      stats.duplicateSkipped = (stats.duplicateSkipped || 0) + dropped;
      console.log(`   \u21b7 [Duplicate Skipped] ${opts.sourceName ?? 'source'}: ${dropped} of ${toInsert.length} row(s) already owned by another job (one lookup)`);
      toInsert.splice(0, toInsert.length, ...kept);
    }
  }
  if (toInsert.length === 0) return;
          const doInsert = () =>
            supabase
              .from('jobs')
              .insert(toInsert)
              .select('id, source_job_id, scoring_inputs');
          const firstInsert = await jobsWrite(doInsert, { rows: toInsert.length });
          if (firstInsert.status === 'deferred') {
            countDeferred(stats, toInsert.length);
            return;
          }
          let { data: insertedRows, error: insErr } = firstInsert.value;
          // One retry before the row-by-row fallback, for the same reason the update path retries: a statement
          // timeout on a batch of N rows otherwise falls straight into the fallback, where every row that also
          // times out is counted, so one transient statement can spend N rows of a budget sized at 1 percent
          // (50 for a 5,000-row source) and fail the shard the budget exists to protect. If the retry times
          // out too, the fallback is doing exactly what it is for: isolating the rows that really are bad.
          if (insErr && isRetryableWriteError(insErr)) {
            await new Promise((r) => setTimeout(r, retryDelayFor(insErr, 0, retryDelayMs)));
            const retriedInsert = await jobsWrite(doInsert, { rows: toInsert.length });
            if (retriedInsert.status === 'deferred') {
              countDeferred(stats, toInsert.length);
              return;
            }
            ({ data: insertedRows, error: insErr } = retriedInsert.value);
          }
          // A deadlock gets its own single retry, here and only here, because this statement is idempotent: the upsert
          // is keyed on (source, source_job_id), so sending it again cannot double-count. Jittered 150-500ms rather
          // than the lock path's six seconds - Postgres has already aborted the loser and the winner is running, so
          // there is nothing to wait out, only an ordering to break. A second 40P01 falls through to the row-by-row
          // fallback exactly as a second lock timeout does, and is counted as a write failure (owner, 25 Dec 2026).
          if (insErr && isDeadlock(insErr)) {
            stats.deadlockRetried = (stats.deadlockRetried || 0) + 1;
            await new Promise((r) => setTimeout(r, deadlockRetryDelayMs()));
            const retriedDeadlock = await jobsWrite(doInsert, { rows: toInsert.length });
            if (retriedDeadlock.status === 'deferred') {
              countDeferred(stats, toInsert.length);
              return;
            }
            ({ data: insertedRows, error: insErr } = retriedDeadlock.value);
          }

          // Landing the rows (29 Dec 2026). The batch is one statement; a batch that fails is split in half and each
          // half tried as a batch, down to single rows, so one bad row costs its own statement instead of costing every
          // other row on the board its batching. What that was worth: BAYADA Home Health Care wrote 43 new and 14
          // changed rows with 100 statements - 43 + 43 + 14, one per new row, one for its body, one per changed row -
          // because the whole batch went single, and the log said nothing about it.
          // The accounting the budget depends on is unchanged: a row that fails is counted once, through
          // recordInsertFailure, exactly as the row-by-row loop counted it. Statements on an all-bad batch go from N
          // to 2N-1; with k bad rows out of N they go from N to O(k log N).
          const landed: any[] = [];
          let failedRows = 0;
          const insertBatch = async (rows: any[]): Promise<void> => {
            // A single row keeps the shape it always had - maybeSingle, one row back rather than an array - so the
            // isolation pass writes exactly what the old row-by-row loop wrote, and a fake client that tells the two
            // paths apart by that call still can.
            const write = await jobsWrite(
              () => (rows.length === 1
                ? supabase.from('jobs').insert(rows).select('id, source_job_id, scoring_inputs').maybeSingle()
                : supabase.from('jobs').insert(rows).select('id, source_job_id, scoring_inputs')),
              { rows: rows.length }
            );
            if (write.status === 'deferred') {
              countDeferred(stats, rows.length);
              return;
            }
            const { data: batchRows, error: batchErr } = write.value;
            if (!batchErr && batchRows) {
              landed.push(...(Array.isArray(batchRows) ? batchRows : [batchRows]) as any[]);
              return;
            }
            if (rows.length === 1) {
              failedRows += 1;
              recordInsertFailure(stats, rows[0], batchErr);
              return;
            }
            const mid = Math.ceil(rows.length / 2);
            await insertBatch(rows.slice(0, mid));
            await insertBatch(rows.slice(mid));
          };

          if (!insErr && insertedRows) {
            landed.push(...(insertedRows as any[]));
          } else {
            console.log(`   \u21b7 [Insert Fallback] ${opts.sourceName ?? 'source'}: batch insert of ${toInsert.length} row(s) failed (${insErr?.message ?? insErr}); retrying in halves down to single rows`);
            await insertBatch(toInsert);
            if (failedRows > 0) {
              console.log(`   \u21b7 [Insert Fallback] ${opts.sourceName ?? 'source'}: ${failedRows} of ${toInsert.length} row(s) could not be inserted on their own either, and are counted against the write-error budget`);
            }
          }

          if (landed.length > 0) {
            stats.inserted += landed.length;
            for (const r of landed) if (r.source_job_id) stats.writtenSourceJobIds?.add(r.source_job_id);
            if (hasJobDescriptionsTable) {
              const descBatch = landed
                .map((r: any) => {
                  const original = batchChunk.find((b) => b.source_job_id === r.source_job_id);
                  if (!original?.description) return null;
                  return {
                    job_id: r.id,
                    description_text: original.description,
                    ...descriptionCharsField(original.description),
                    updated_at: new Date().toISOString(),
                    ...descriptionSectionsFields(original.description, original.source, original.source_job_id, original.descriptionFull),
                  };
                })
                .filter((x: any): x is ({ job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown>) => x !== null);

              // A row that landed with no text at all is the board's own shape (careerplug publishes none), and it is
              // counted rather than fixed: the row is right and the corpus should be able to say how many of its jobs
              // carry no body because nobody wrote one, not because a write was lost (2 Jan 2027).
              const withoutText = landed.length - descBatch.length;
              if (withoutText > 0) stats.insertedWithNoText = (stats.insertedWithNoText || 0) + withoutText;
              if (descBatch.length > 0) {
                const writeDescriptions = () => supabase.from('job_descriptions').upsert(descBatch, { onConflict: 'job_id' });
                const descWrite = await jobsWrite(writeDescriptions, { rows: descBatch.length });
                if (descWrite.status === 'deferred') {
                  countDeferred(stats, descBatch.length);
                } else {
                  // The result of this statement used to be dropped on the floor, so one failed batch lost every text
                  // it carried while the run reported "inserted N, errors none" (2 Jan 2027). The upsert is keyed on
                  // job_id, so a second send cannot double-write: one retry, and then the loss is named.
                  let descErr: any = (descWrite.value as any)?.error ?? null;
                  if (descErr) {
                    await new Promise((r) => setTimeout(r, retryDelayFor(descErr, 0, retryDelayMs)));
                    const retriedDescriptions = await jobsWrite(writeDescriptions, { rows: descBatch.length });
                    if (retriedDescriptions.status === 'deferred') {
                      // Deferred is not lost (2 Jan 2027, reviewer): the statement never ran, so the texts wait for the
                      // next visit. Clearing the first error is what keeps this batch out of descriptionsLost - counting
                      // both would report a loss that did not happen.
                      countDeferred(stats, descBatch.length);
                      descErr = null;
                    } else {
                      descErr = (retriedDescriptions.value as any)?.error ?? null;
                    }
                  }
                  if (descErr) {
                    recordDegradation('job descriptions', (descErr as any)?.message ?? descErr);
                    stats.descriptionsLost = (stats.descriptionsLost || 0) + descBatch.length;
                    console.log(`   \u26a0\ufe0f [Description Lost] ${opts.sourceName ?? 'source'}: ${descBatch.length} text(s) could not be stored after a retry, and are counted as lost`);
                  }
                }
                await fillMissingScoringInputs(
                  supabase,
                  landed.map((r: any) => ({
                    id: r.id as string,
                    existing: r.scoring_inputs,
                    original: batchChunk.find((b) => b.source_job_id === r.source_job_id),
                  }))
                );
              }
            }
          }
}

/**
 * Updates existing jobs row by row. A failed update is retried once (transient statement timeouts),
 * and only a second failure counts as a failed job. The first error message is returned so it can be logged.
 */
/**
 * The stored body text for each id, read once per update pass.
 *
 * Null means the read failed, and a failed read must never be read as "no stored body": that would let a stub
 * overwrite a real body again, silently, which is the defect this read exists to stop.
 */
async function readStoredBodies(supabase: any, ids: string[]): Promise<Map<string, string> | null> {
  const stored = new Map<string, string>();
  // Row 499 (29 Dec 2026): the ids are already in hand, so a visit's whole set is one read up to the stated bound and
  // is paged only beyond it. The failure path is unchanged: a read that errors still returns null, and a caller reads
  // that as "keep every stored body", never as "no stored body".
  for (const slice of chunkStoredBodyIds(ids)) {
    const { data, error } = await supabase
      .from('job_descriptions')
      .select('job_id, description_text')
      .in('job_id', slice);
    if (error) {
      console.warn(`   \u26a0\ufe0f stored description read failed; keeping every stored body this pass: ${error.message || error}`);
      return null;
    }
    for (const row of (data ?? []) as Array<{ job_id: string; description_text: string | null }>) {
      stored.set(row.job_id, row.description_text ?? '');
    }
  }
  return stored;
}

/**
 * Exactly the columns the single-row update writes, and nothing else (22 Dec 2026).
 *
 * One builder for both paths on purpose: the bulk call has to send the same columns the per-row call sends, and the
 * only way that stays true is if neither path can name a column the other does not. buildBulkUpdateRow adds the id and
 * nothing else, which is what a cell asserts.
 */
export function buildJobUpdateFields(item: any, seenAt: string): Record<string, unknown> {
  return {
    ...buildJobUpdatePayload(item, seenAt),
    last_seen_at: seenAt,
    // A re-fetch of a still-listed job extends its expiry. Without this a row that cleanup or a board drop once
    // expired keeps that past date when the same posting comes back, which is how 4,060 live rows ended up past
    // their own expires_at on 21 Dec while being refreshed every day.
    expires_at: expiresAtForFetch(seenAt),
    is_active: true,
    status: 'active',
  };
}

/** One row of a bulk call: the same fields the per-row update sends, plus the id it applies to. */
export function buildBulkUpdateRow(id: string, item: any, seenAt: string): Record<string, unknown> {
  return { ...buildJobUpdateFields(item, seenAt), id };
}

/** The stamp a row's write carries: its own if it has one, else this run's fetch instant. Shared by both paths. */
export function updateSeenAt(item: any, fetchInstant: string | undefined): string {
  return (item as any)?.__seenAt ?? fetchInstant ?? new Date().toISOString();
}

/**
 * Bulk update counters for the run's one line (23 Dec 2026).
 *
 * Why this exists: without it, the only evidence that the bulk path ran was the absence of a warning and a number
 * that moved. Silence and success look the same in a log, and a flag that is on with nothing to show for it is a
 * variable in an experiment nobody can read. `calls` and `rows` are the positive evidence; `fallbacks` is the
 * negative one, counted rather than inferred from warnings that a reader has to know how to look for.
 *
 * Module state, like jobsWriteGate, and reset once at the start of a run so a second run in one process cannot inherit
 * the first one's numbers.
 */
export const bulkUpdateStats = {
  calls: 0,
  rows: 0,
  fallbacks: 0,
  deferred: 0,
  // How the calls were spread across chunk sizes (23 Dec 2026). `rows` alone says how many rows went through and
  // nothing about how they were batched, so the one question this path exists to answer - rows per call against the
  // single-row path's cost - could only be reached by reading a log that does not exist while a fire is running.
  // Five buckets and the extremes answer it from the run's own line.
  chunks: { one: 0, twoToFive: 0, sixToTen: 0, elevenToTwenty: 0, twentyOneToTwentyFive: 0 },
  minChunk: 0,
  maxChunk: 0,
};

export function resetBulkUpdateStats(): void {
  bulkUpdateStats.calls = 0;
  bulkUpdateStats.rows = 0;
  bulkUpdateStats.fallbacks = 0;
  bulkUpdateStats.deferred = 0;
  bulkUpdateStats.chunks = { one: 0, twoToFive: 0, sixToTen: 0, elevenToTwenty: 0, twentyOneToTwentyFive: 0 };
  bulkUpdateStats.minChunk = 0;
  bulkUpdateStats.maxChunk = 0;
}

/**
 * Count one call's chunk into its bucket. Called only where a call actually answered, so the histogram describes the
 * batches that reached the function rather than the ones that fell back.
 */
export function recordBulkChunkSize(size: number): void {
  if (size <= 1) bulkUpdateStats.chunks.one++;
  else if (size <= 5) bulkUpdateStats.chunks.twoToFive++;
  else if (size <= 10) bulkUpdateStats.chunks.sixToTen++;
  else if (size <= 20) bulkUpdateStats.chunks.elevenToTwenty++;
  else bulkUpdateStats.chunks.twentyOneToTwentyFive++;
  if (bulkUpdateStats.minChunk === 0 || size < bulkUpdateStats.minChunk) bulkUpdateStats.minChunk = size;
  if (size > bulkUpdateStats.maxChunk) bulkUpdateStats.maxChunk = size;
}

/**
 * The run's one line, greppable and out of the way.
 *
 * `calls=0` with the flag on is the reading that matters: it means the path was never taken, which is a different
 * failure from a path that ran and fell back, and the two used to look identical.
 */
export function bulkUpdateSummaryLine(
  state: { flagOn?: boolean; functionPresent?: boolean } = {},
): string {
  const flagOn = state.flagOn ?? ingestFlagOn(process.env[INGEST_BULK_UPDATES_FLAG]);
  const functionPresent = state.functionPresent ?? hasBulkUpdateFunction;
  return (
    `🔁 [Bulk Updates] flag=${flagOn} fn=${functionPresent} ` +
    `calls=${bulkUpdateStats.calls} rows=${bulkUpdateStats.rows} ` +
    `fallbacks=${bulkUpdateStats.fallbacks} deferred=${bulkUpdateStats.deferred} ` +
    `chunks=1:${bulkUpdateStats.chunks.one},2-5:${bulkUpdateStats.chunks.twoToFive},` +
    `6-10:${bulkUpdateStats.chunks.sixToTen},11-20:${bulkUpdateStats.chunks.elevenToTwenty},` +
    `21-25:${bulkUpdateStats.chunks.twentyOneToTwentyFive} ` +
    `min=${bulkUpdateStats.minChunk} max=${bulkUpdateStats.maxChunk}`
  );
}

/**
 * Write one chunk of changed jobs in a single call (22 Dec 2026).
 *
 * Returns true when the call answered and the chunk is settled - including a chunk where every row lost its race,
 * and a chunk the write gate deferred. Returns false when the caller must run the chunk the old way, which happens on
 * a failed call, a missing function, or a response it cannot read.
 *
 * Double counting is impossible by construction, not by care: the function is one statement per row inside one
 * transaction, so a call either lands every row it returns or none of them, and a row that did land is refused by the
 * guard on any later attempt (`j.last_seen_at < the row's stamp` no longer holds). That is why the fallback after a
 * failed or unreadable call is safe even when some rows applied.
 */
export async function tryBulkUpdateChunk(
  supabase: any,
  chunk: Array<{ id: string; item: any; original: NormalizedJob }>,
  stats: SourceStats,
  fetchInstant: string | undefined,
  onApplied: (row: { id: string; item: any; original: NormalizedJob }) => void,
  onRaceLost: () => void,
  /**
   * The body and the re-derived value for a row, when the one-call path is on: they ride in the same request instead of
   * being written by two more. Absent means today's payload, byte for byte.
   */
  rowExtras?: (row: { id: string; item: any; original: NormalizedJob }) => Record<string, unknown>
): Promise<boolean> {
  const rows = chunk.map(({ id, item, original }) => {
    const base = buildBulkUpdateRow(id, item, updateSeenAt(item, fetchInstant));
    if (!rowExtras) return base;
    const extras = rowExtras({ id, item, original });
    // A null description is "no body to write", never "write null": the function's own predicate refuses a null body
    // anyway, but sending it would read as an intent to clear the column.
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(extras)) if (v !== undefined) cleaned[k] = v;
    return { ...base, ...cleaned };
  });
  const write = await jobsWrite(() => supabase.rpc('jobs_apply_updates', { p_updates: rows }), { rows: rows.length });
  if (write.status === 'deferred') {
    bulkUpdateStats.deferred++;
    countDeferred(stats, rows.length);
    return true;
  }
  const { data, error } = (write.value ?? {}) as { data?: unknown; error?: { message?: string } | null };
  if (error) {
    bulkUpdateStats.fallbacks++;
    console.warn(
      `   \u26a0\ufe0f [Bulk Updates] ${error.message || error}: ${rows.length} row(s) go through the one-by-one path instead.`
    );
    return false;
  }
  if (!Array.isArray(data)) {
    // The call answered but not in a shape we can read. The rows may well have applied; the guard makes re-running
    // them a no-op, so the one-by-one path is safe, and it is the only path that can still count what happened.
    bulkUpdateStats.fallbacks++;
    console.warn(`   \u26a0\ufe0f [Bulk Updates] unreadable response for ${rows.length} row(s); one-by-one path instead.`);
    return false;
  }
  bulkUpdateStats.calls++;
  bulkUpdateStats.rows += rows.length;
  recordBulkChunkSize(rows.length);
  const applied = new Set<string>();
  for (const row of data as Array<{ job_id?: string }>) if (row && row.job_id) applied.add(row.job_id);
  for (const row of chunk) {
    if (applied.has(row.id)) onApplied(row);
    else onRaceLost();
  }
  return true;
}

/**
 * The bookkeeping a written row owes, in one place (22 Dec 2026).
 *
 * It was inline in the per-row update loop until the bulk path needed the same work for the rows its call confirmed.
 * Two copies of this is how a bulk write stops growing a stored body, or stops re-deriving a value the new body
 * changes - and neither failure shows up in a row count. Both paths call this, so both owe the same thing.
 */
/**
 * The body and the re-derived value one row owes, decided once (24 Dec).
 *
 * Both write paths need this answer and they need it at different moments: the one-call path must know it BEFORE its
 * request (the values ride in the payload), the one-by-one path knows it after its own write. Copying the block into
 * both is how a bulk write stops growing a stored body - the failure the comment inside records - so it lives here and
 * both paths call it.
 */
export function workForRow(args: {
  id: string;
  original: NormalizedJob | undefined;
  hasJobDescriptionsTable: boolean;
  storedBodies: Map<string, string> | null;
}): {
  desc?: { job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown>;
  rescore?: { id: string; scoring_inputs: ReturnType<typeof deriveScoringInputs> };
} {
  const { id, original, hasJobDescriptionsTable, storedBodies } = args;
  if (
    !(
      hasJobDescriptionsTable &&
      original?.description &&
      storedBodies &&
      shouldReplaceStoredBody(storedBodies.get(id), original.description)
    )
  ) {
    return {};
  }
  const desc = {
    job_id: id,
    description_text: original.description,
    ...descriptionCharsField(original.description),
    updated_at: new Date().toISOString(),
    ...descriptionSectionsFields(original.description, original.source, original.source_job_id, original.descriptionFull),
  };
  // The stored value was derived from a body no longer than the one being replaced, and stored bodies only grow
  // (shouldReplaceStoredBody), so a body that at least doubled and grew 200 characters also satisfies the provenance
  // rule against that value's own `from`. This is what stops a value taken from a 300-character snippet from
  // outliving the real body that replaced it - the second half of the freeze rule.
  const storedBody = (storedBodies!.get(id) ?? '').trim();
  const nextBody = original.description.trim();
  // The growth test compares what is STORED (that is what the stored value was derived from); the derivation itself
  // reads the extraction-length body.
  const nextExtractionBody = (original.descriptionFull ?? original.description).trim();
  if (!bodyGrewMaterially(storedBody.length, nextBody.length)) return { desc };
  try {
    const derived = deriveScoringInputs({
      title: original.title ?? '',
      description: nextExtractionBody,
      skills: rowSkillsForIngest(original),
      category: original.category ?? undefined,
    });
    return saysNothing(derived) ? { desc } : { desc, rescore: { id, scoring_inputs: derived } };
  } catch (deriveErr) {
    console.warn(`   \u26a0\ufe0f scoring_inputs re-derive skipped for ${id} (non-fatal): ${(deriveErr as Error)?.message || deriveErr}`);
    return { desc };
  }
}

function recordAppliedUpdate(args: {
  id: string;
  original: NormalizedJob | undefined;
  stats: SourceStats;
  hasJobDescriptionsTable: boolean;
  storedBodies: Map<string, string> | null;
  descRows: Array<{ job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown>>;
  rescoreRows: Array<{ id: string; scoring_inputs: ReturnType<typeof deriveScoringInputs> }>;
  /**
   * True when the call that applied this row already wrote its body and its re-derived value, because they rode in the
   * payload. The counters still run - the row applied either way - but the two follow-up requests do not.
   */
  alreadyWritten?: boolean;
}): void {
  const { id, original, stats, hasJobDescriptionsTable, storedBodies, descRows, rescoreRows, alreadyWritten } = args;
  stats.updated++;
  if (original?.source_job_id) stats.writtenSourceJobIds?.add(original.source_job_id);
  if (alreadyWritten) return;
  const work = workForRow({ id, original, hasJobDescriptionsTable, storedBodies });
  if (work.desc) descRows.push(work.desc);
  if (work.rescore) rescoreRows.push(work.rescore);
}

export async function updateExistingJobs(
  supabase: any,
  toUpdate: Array<{ id: string; item: any; original: NormalizedJob; stored?: Record<string, unknown> }>,
  stats: SourceStats,
  hasJobDescriptionsTable: boolean,
  retryDelayMs: number = UPDATE_RETRY_DELAY_MS,
  chunkSize: number = 5,
  fetchInstant?: string,
  /**
   * True on the end-of-shard pass. A row still contended then is left where it is: it is not evidence about the source
   * either way, and a retry that re-queues itself is a loop, not a retry.
   */
  retryPass: boolean = false,
  /**
   * The adapter type this source came from, when the caller knows it. Only the one-call staging reads it: the rollout is
   * one source type for one fire first, and without the type in hand there is nothing to stage on.
   */
  sourceType?: string
): Promise<string | null> {
  let firstError: string | null = null;
  let raceLost = 0;
  // Owner, 16 Dec: the incoming text used to replace whatever was stored, and adapters send stubs - 873 rows lost
  // real bodies to 27-47 character summaries in one pass, which leaves their stored scoring_inputs with nothing to
  // stand on. The stored bodies are read once here; a shorter incoming body is not written at all.
  const storedBodies = hasJobDescriptionsTable
    ? await readStoredBodies(supabase, toUpdate.filter(({ original }) => Boolean(original?.description)).map(({ id }) => id))
    : null;
  // An absent country code never overwrites a stored one (29 Dec 2026). Settled here, above both write paths - the bulk
  // rpc('jobs_apply_updates') and the per-row .update() below - so neither can send a null over a stored code. A row
  // with no stored values in hand (a plain identity hit) is left as it was: there is nothing to keep.
  toUpdate = toUpdate.map((u) => (u.stored ? { ...u, item: keepStoredCountryCode(u.item, u.stored) } : u));
  if (hasJobDescriptionsTable) {
    // Settled above both write paths, so the bulk call and the one-by-one update send the same columns. A failed read
    // keeps every stored body this pass, so it keeps their values too.
    toUpdate = toUpdate.map((u) => !u.stored || !u.original?.description ? u : {
      ...u,
      item: storedBodies ? settleBodyDerivedColumns(u.item, u.original, u.stored, storedBodies.get(u.id)) : withoutBodyDerivedColumns(u.item),
    });
  }
  for (let i = 0; i < toUpdate.length; i += chunkSize) {
    const chunk = toUpdate.slice(i, i + chunkSize);
    const descRows: Array<{ job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown>> = [];
    const rescoreRows: Array<{ id: string; scoring_inputs: ReturnType<typeof deriveScoringInputs> }> = [];
    // Bulk path first (22 Dec 2026). One call for the chunk; if it cannot answer, the per-row loop below runs the same
    // chunk exactly as it always has, so the flag can only change how many round trips a run makes, never what a row
    // ends up holding.
    // One call per source (24 Dec): the body and the re-derived value ride in the bulk payload, so a row that lands
    // costs no further request. Off unless the flag is on AND the function that writes them is in place - with the flag
    // on and the old function, the two writes would silently not happen, which is why the flag is off at merge.
    const oneCallTypes = (process.env.INGEST_ONE_CALL_TYPES ?? '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    const oneCall =
      ingestFlagOn(process.env[INGEST_ONE_CALL_FLAG]) &&
      hasBulkUpdateFunction &&
      (oneCallTypes.length === 0 || (sourceType !== undefined && oneCallTypes.includes(sourceType)));
    const bulkSettled =
      ingestFlagOn(process.env[INGEST_BULK_UPDATES_FLAG]) && hasBulkUpdateFunction && chunk.length > 1
        ? await tryBulkUpdateChunk(
            supabase,
            chunk,
            stats,
            fetchInstant,
            ({ id, original }) =>
              recordAppliedUpdate({
                id,
                original,
                stats,
                hasJobDescriptionsTable,
                storedBodies,
                descRows,
                rescoreRows,
                alreadyWritten: oneCall,
              }),
            () => {
              raceLost++;
            },
            oneCall
              ? ({ id, original }) => {
                  const work = workForRow({ id, original, hasJobDescriptionsTable, storedBodies });
                  const extras: Record<string, unknown> = {};
                  if (work.desc) {
                    extras.description_text = work.desc.description_text;
                    extras.description_sections = (work.desc as Record<string, unknown>).sections ?? null;
                    extras.description_sections_version = (work.desc as Record<string, unknown>).sections_version ?? null;
                  }
                  if (work.rescore) extras.scoring_inputs = work.rescore.scoring_inputs;
                  return extras;
                }
              : undefined
          )
        : false;
    if (!bulkSettled) {
    await Promise.all(
      chunk.map(async ({ id, item, original }) => {
        // Conditional on this run's stamp being newer than the row's stored last_seen_at. Two overlapping runs can
        // both read the same row as changed; without the condition the later write overwrites the earlier one's
        // fresher row with older content, and the row ends up holding fields from both fetches. Inserts are
        // protected by the unique constraint turning that race into a loud 23505; updates had no protection at all.
        //
        // Row 46: the stamp is the instant this run FETCHED the source, not the instant it got around to writing
        // the row. Stamped at write time, "newer" meant "a later writer", and an old run that fetched at 21:05 and
        // resumed at 22:30 stamped 22:30 - later than the 22:06 a fresh run had already written - so the guard waved
        // the older content through and the row ended up holding the older fetch. Newer must mean newer data, not a
        // later writer. With no fetch instant supplied the write-time stamp is kept, which is the behaviour every
        // caller had before this.
        const seenAt = updateSeenAt(item, fetchInstant);
        // An unknown source date must not erase a previously known posting date; discovered_at is
        // insert-only. Same builder the change decision compares against, so the two cannot drift. The sighting is
        // passed in so a re-fetch extends expires_at instead of leaving it at the source's own date.
        // The same builder the bulk path uses: one definition of what an update writes, so the two paths cannot
        // send different columns for the same row.
        const doUpdate = () =>
          supabase
            .from('jobs')
            .update(buildJobUpdateFields(item, seenAt))
            .eq('id', id)
            .lt('last_seen_at', seenAt)
            .select('id');

        const firstUpdate = await jobsWrite(doUpdate, { rows: 1 });
        if (firstUpdate.status === 'deferred') {
          countDeferred(stats, 1);
          return;
        }
        let { error: updErr, data: updData } = firstUpdate.value;
        if (updErr) {
          // The retry waits past the error it is retrying: a lock timeout means another writer held the row for
          // the role's whole 5s lock window, so 500ms later is inside the same hold.
          await new Promise((r) => setTimeout(r, retryDelayFor(updErr, 0, retryDelayMs)));
          const retriedUpdate = await jobsWrite(doUpdate, { rows: 1 });
          if (retriedUpdate.status === 'deferred') {
            countDeferred(stats, 1);
            return;
          }
          ({ error: updErr, data: updData } = retriedUpdate.value);
        }

        // The guard filtered the write: another run refreshed this row after this one fetched it, so its content is
        // newer than ours. Counted and reported, never dropped in silence - a row missing from the update count has
        // to be visible in the run log, or a mixed row becomes invisible instead of loud.
        if (!updErr && Array.isArray(updData) && updData.length === 0) {
          raceLost++;
          return;
        }

        if (!updErr) {
          recordAppliedUpdate({ id, original, stats, hasJobDescriptionsTable, storedBodies, descRows, rescoreRows });
        } else if (isLockTimeout(updErr)) {
          // Contention, not data (21 Dec). A row another writer held says nothing about the source, and the budget
          // exists to catch a source writing bad rows - so it gets its own counter and one retry at the end of the
          // shard, when the overlapping cohort has usually finished. The classifier that draws this line has been in
          // this file all along; it was consulted for the retry decision and never for the counting decision, which is
          // how a transient lock storm on our own table failed a shard that had done 1,466 of its 1,597 sources.
          if (retryPass) {
            // Counted separately: `contended` is how much contention the source hit, and adding the retry pass to it
            // would count one row twice and make the number unreadable beside `failed`.
            stats.stillContended = (stats.stillContended || 0) + 1;
          } else {
            stats.contended = (stats.contended || 0) + 1;
            (stats.contendedRows ||= []).push({ id, item: { ...(item as any), __seenAt: seenAt }, original });
          }
        } else {
          stats.failed++;
          stats.failedStatements = (stats.failedStatements || 0) + 1;
          if (!firstError) firstError = updErr.message || String(updErr);
          recordWriteError(stats, firstError);
        }
      })
    );
    }
    // One batched upsert per chunk instead of one request per row (pg_stat_statements: 1.78M single calls).
    if (descRows.length > 0) {
      // A duplicate job_id inside one batch makes Postgres reject the whole upsert: keep the last row per id.
      const byJobId = new Map<string, (typeof descRows)[number]>();
      for (const row of descRows) byJobId.set(row.job_id, row);
      const descWrite = await jobsWrite(
        () => supabase.from('job_descriptions').upsert(Array.from(byJobId.values()), { onConflict: 'job_id' }),
        { rows: byJobId.size }
      );
      if (descWrite.status === 'deferred') {
        countDeferred(stats, byJobId.size);
        continue;
      }
      const { error: descErr } = descWrite.value ?? { error: null };
      if (descErr) console.warn(`   ⚠️ job_descriptions batch upsert failed (non-fatal): ${descErr.message || descErr}`);
    }
    // Rare by construction - the body at least doubled - so this stays a per-row write rather than a new batch shape.
    // A row whose new body states nothing keeps the value it has: overwriting it would trade a stale value for a
    // wrong one.
    for (const row of rescoreRows) {
      const rescored = await jobsWrite(
        () => supabase.from('jobs').update({ scoring_inputs: row.scoring_inputs }).eq('id', row.id),
        { rows: 1 }
      );
      if (rescored.status === 'deferred') continue;
      const { error: rescoreErr } = rescored.value;
      if (rescoreErr) {
        console.warn(`   ⚠️ scoring_inputs re-derive failed for ${row.id} (non-fatal): ${rescoreErr.message || rescoreErr}`);
      }
    }
  }
  if (raceLost > 0) {
    stats.raceSkipped = (stats.raceSkipped || 0) + raceLost;
    console.warn(`   \u21b7 [Update Race] ${raceLost} row(s) were refreshed by another run after this one fetched them; `
      + `their writes were skipped rather than overwriting the newer content.`);
  }
  return firstError;
}

export interface IngestRunRecordOptions {
  isDryRun: boolean;
  isShardedRun: boolean;
  isScheduledRun: boolean;
  boardRecordsOut?: Record<string, unknown>;
  /** Whether board self-healing was on for this run; decides if board_health rides along in coverage. */
  selfHealOn?: boolean;
  /**
   * What the deadline watchdog recorded, when it fired (27 Dec 2026). Carried in coverage so the hang is a fact on the
   * ledger rather than a sentence in a log - the source health gate reads it, and a run that needed the watchdog is
   * not a clean visit.
   */
  watchdog?: WatchdogCoverage | null;
  /** Set when the row is being written because the run threw: the row says failed, not success. */
  forcedStatus?: 'failed';
  /** What this visit to its shard covered. Recorded in coverage so the next visit can resume, and so a cut run
   *  cannot read as a complete one. */
  shardProgress?: ShardProgress | null;
  /** The row this run wrote when it started (insertRunStart). When present the run is recorded by updating it. */
  runId?: string | null;
  /**
   * The summary the console already printed. Passed in so the stored row and the printed summary are one composed
   * value rather than two calls that happen to agree today (21 Dec).
   */
  runSummary?: RunRecordSummary;
  /**
   * Why the row is failed when the summary cannot say it - the deadline watchdog (22 Dec). Appended to `error` beside
   * any degraded-feature note, so a reader can tell a hung run from one that threw.
   */
  errorNote?: string;
}

/** Coverage of one visit to one shard, in numbers rather than in shape. */
export interface ShardProgress {
  shard_id: number | null;
  /** Sources in the shard slice, the whole work list rather than what was left after a resume. */
  slice_size: number;
  /** Index into the slice where the next visit starts; 0 once the slice is complete. Informational only: the next
   *  visit resumes from last_source_id, because this index shifts when the config gains a source above it. */
  next_index: number;
  /** The last source this run attempted, in slice order. The resume point is this id's position in today's slice. */
  last_source_id: string | null;
  sources_attempted: number;
  sources_with_rows: number;
  /** Sources that put at least one row into the corpus, which is what the coverage line prints. */
  sources_written: number;
  sources_left: number;
  jobs_fetched: number;
  jobs_written: number;
  stopped_by: 'cap' | 'deadline' | null;
  complete: boolean;
  /** How the next visit chooses its order: the fixed config order, or never-attempted-first then longest-wait-first. */
  order?: 'config' | 'visit_age';
  /**
   * Boards this visit found blocked, with how the block was recognised and when it was first seen.
   *
   * This is the memory the next visit for this shard compares against: a block is "long" when the board was blocked at
   * the previous visit too and first_seen is more than a day old. It rides in the run row rather than a new column, so
   * nothing about the schema changes.
   */
  blocked?: BlockedMemoryEntry[];
  /** Never-visited sources this visit promoted to the front, and the ones it deferred to a later rotation. */
  unvisited_promoted?: number;
  unvisited_deferred?: number;
  /**
   * The never-visited ids this visit deferred, with how many visits each has now waited (22 Dec). This is the next
   * visit's carry-over: without it, "deferred to a later rotation" is a promise nothing keeps, because the order is
   * recomputed from config position every visit and a source behind a larger deferred set is never reached.
   */
  deferred_queue?: Array<{ id: string; deferred: number }>;
}

/** The cursor a previous visit left for this shard, read back from ingest_runs. */
export interface ShardCursor {
  /** The last source id that visit attempted; the resume point is its position in today's slice. */
  lastSourceId: string | null;
  sliceSize: number | null;
  from: string | null;
}

/**
 * Pick the newest recorded progress for this shard out of recent ingest_runs rows.
 *
 * The cursor lives in ingest_runs.per_source_counts.coverage.shard_progress - a row and a JSONB column this code
 * already writes - so it survives a deploy and needs no migration. Anything unreadable means index 0, which is the
 * old behaviour rather than a wrong resume.
 */
export function pickShardCursor(rows: readonly any[], shardId: number | null): ShardCursor {
  if (shardId === null || !Number.isFinite(shardId)) return { lastSourceId: null, sliceSize: null, from: null };
  const withProgress = rows
    .map((row) => ({ row, progress: row?.per_source_counts?.coverage?.shard_progress ?? null, shard: row?.per_source_counts?.coverage?.shard_id }))
    .filter(({ progress, shard }) => progress && Number(shard) === shardId)
    .sort((a, b) => String(b.row?.finished_at ?? '').localeCompare(String(a.row?.finished_at ?? '')));
  const top = withProgress[0];
  if (!top) return { lastSourceId: null, sliceSize: null, from: null };
  const lastId = top.progress.last_source_id;
  const size = Number(top.progress.slice_size);
  return {
    lastSourceId: typeof lastId === 'string' && lastId.length > 0 ? lastId : null,
    sliceSize: Number.isSafeInteger(size) && size > 0 ? size : null,
    from: typeof top.row?.finished_at === 'string' ? top.row.finished_at : null,
  };
}

/**
 * The row a run writes when it STARTS.
 *
 * The record is written at the end, so from the table alone "no run has recorded" and "no run is happening" look
 * identical, which is the same trap as a wired board that has never been fetched: on 13 Dec a run that was writing
 * tens of thousands of rows was invisible in ingest_runs for its whole hour. This writes status "running" with
 * finished_at null at the start, and the run updates that same row when it ends, so there is still one row per run.
 *
 * A row like this must never read as a completed run. Every reader that judges whether a run happened keys on
 * finished_at: radarAggregate orders by finished_at with nullsFirst:false, scripts/check-source-health.ts filters
 * finished_at >= since, and src/lib/observability/sourceHealth.ts skips status "running" outright (isInFlightRun), so
 * an in-flight row neither completes a cycle nor fails a shard. The fire guard in .github/workflows/ingest.yml reads
 * the GitHub Actions API for running or succeeded "Ingest Jobs" jobs, not this table, so no row here can block a fire.
 */
export async function insertRunStart(
  supabase: SupabaseClient | null,
  opts: { startedAt: string; isDryRun: boolean; isShardedRun: boolean; isScheduledRun: boolean }
): Promise<string | null> {
  if (!hasIngestRunsTable || !supabase || opts.isDryRun) return null;
  // A row a dead run left saying running is closed before this run adds its own, so the table never shows two
  // in-flight runs when only one is alive. GitHub is asked first, because a cancelled run is dead long before it
  // is three hours old; the age sweep then closes whatever GitHub could not judge.
  await closeRunsGithubSaysAreOver(supabase, new Date(opts.startedAt));
  await closeStaleRunRows(supabase, new Date(opts.startedAt));
  try {
    const effectiveCycleId = CYCLE_ID || (opts.isShardedRun ? `cycle-${opts.startedAt}` : `standalone-${opts.startedAt}`);
    const coverage = {
      ...buildRunCoverage({
        cycleId: effectiveCycleId,
        shardId: SHARD_INDEX,
        shardSource: SHARD_SOURCE,
        totalShards: TOTAL_SHARDS,
        isScheduledRun: opts.isScheduledRun,
        coveredShards: COVERED_SHARDS,
        shardStartedAt: opts.startedAt,
        githubRunId: fireRunId(),
        githubRunAttempt: fireRunAttempt(),
        // No shardComplete on a start row: this fire has not finished its slice yet, and "not yet" is not "no".
        previousCycle: await readCycleProgress(
          supabase,
          opts.startedAt,
          cycleShardCount(TOTAL_SHARDS, opts.isScheduledRun)
        ),
      }),
      in_flight: true,
    };
    const row: Record<string, any> = {
      started_at: opts.startedAt,
      finished_at: null,
      status: 'running',
      companies_processed: 0,
      total_active: 0,
      total_verified: 0,
      per_source_counts: { coverage },
    };
    if (hasCoverageColumn) row.coverage = coverage;
    const { data, error } = await supabase.from('ingest_runs').insert([row]).select('id');
    if (error) {
      console.warn(`   \u26a0\ufe0f ingest_runs start row NOT written: ${error.message}`);
      return null;
    }
    const id = Array.isArray(data) && data[0] && data[0].id ? String(data[0].id) : null;
    if (id) console.log(`[Run Record] start row ${id} written (status running): an in-flight run is visible in ingest_runs.`);
    return id;
  } catch (err: any) {
    console.warn(`   \u26a0\ufe0f ingest_runs start row NOT written: ${err?.message || err}`);
    return null;
  }
}

/** A row that still says running after this long, with no finish, belongs to a process that died. */
export const STALE_RUN_CLOSE_HOURS = 3;

/**
 * Close the rows a dead run left saying `running`.
 *
 * A run writes its start row, then its final record. A process killed between the two (a cancelled job, a runner
 * that vanished, a timeout the in-code deadline did not catch) leaves a row that reads as an in-flight run for
 * ever: one on 20 Dec sat open for eight hours after its job had ended. Every later read of "is something running"
 * sees it - the overlap reads, the cycle-coverage arithmetic, and anything a person looks at when the board says a
 * run is in progress and nothing is writing.
 *
 * Three hours is not a guess about how long a run takes: the in-code deadline stops work at 100 minutes and the
 * job timeout is 120, so nothing legitimate is still running at 180. The row is closed as failed with the reason
 * written down, because a row that disappears silently is worse than one that says why it stopped.
 *
 * Best effort, like every other record this pipeline keeps: a database that cannot take the close must never stop
 * the run that noticed it.
 */
export async function closeStaleRunRows(
  supabase: SupabaseClient | null,
  now: Date = new Date(),
  opts: { tableKnown?: boolean } = {}
): Promise<number> {
  const tableKnown = opts.tableKnown ?? hasIngestRunsTable;
  if (!tableKnown || !supabase) return 0;
  const cutoff = new Date(now.getTime() - STALE_RUN_CLOSE_HOURS * 3_600_000).toISOString();
  try {
    const { data, error } = await supabase
      .from('ingest_runs')
      .update({
        status: 'failed',
        finished_at: now.toISOString(),
        error: 'stale: the run never wrote a finish; closed by a later run',
      })
      .eq('status', 'running')
      .lt('started_at', cutoff)
      .select('id');
    if (error) {
      console.warn(`   stale ingest_runs rows not closed: ${error.message}`);
      return 0;
    }
    const closed = Array.isArray(data) ? data.length : 0;
    if (closed > 0) {
      console.log(`[Run Record] closed ${closed} stale running row(s) older than ${STALE_RUN_CLOSE_HOURS}h: no live run is that old.`);
    }
    return closed;
  } catch (err: any) {
    console.warn(`   stale ingest_runs rows not closed: ${err?.message || err}`);
    return 0;
  }
}

/**
 * Close the rows whose GitHub run has already concluded, whatever their age.
 *
 * The 3-hour sweep above decides on age, and age is the one thing a cancelled run does not leave behind: a job
 * killed at 86 minutes leaves a row that says `running` and looks exactly like a live run until three hours have
 * passed. On 24 Dec that cost real time - the 00:18 row still read `running` with `finished_at: null` ninety
 * minutes after its job had ended, and it blocked the 07:45 sample trigger, which waits on "no ingest_runs row
 * running". A later run had to be told by hand that the run was dead.
 *
 * GitHub is the authority on whether a run is alive. This used to read the run id out of
 * `per_source_counts.coverage.cycle_id` as `<run_id>-<run_attempt>`, and that was wrong: `buildRunCoverage` keeps
 * the PREVIOUS fire's cycle id while the rotation still has shards the cycle has not covered (sourceHealth.ts, the
 * owner's decision of 14 Dec), so a cycle id spans about eleven fires over twenty-one hours. Ten rows in every
 * eleven therefore carried an id belonging to the fire that OPENED the cycle - one that ended hours earlier and is
 * completed - and this function closed them with that fire's updated_at and a reason naming a run that had nothing
 * to do with them. The close was right and the record of when and why it died was another fire's.
 *
 * The row now carries its own fire in `coverage.github_run_id` (27 Dec), and that is read first. Rows written before
 * the field fall back to the cycle id, exactly as this function behaved before the field existed - a fallback that is
 * tested, not assumed - and a row with neither is left to the 3-hour sweep, as it always was.
 *
 * What it deliberately does NOT do:
 *   - it does not lower STALE_RUN_CLOSE_HOURS. The 3-hour sweep stays exactly as it is, and still closes rows
 *     this cannot judge (no cycle id, no token, an API that will not answer);
 *   - it does not treat the 2-minute heartbeat as a liveness test. A quiet run is not a dead one - the heartbeat
 *     pauses while a fire is fetching, and judging on its absence is the mistake that cost 1,639 boards on 24 Dec;
 *   - it never closes a row on a suspicion. No run id, an unreadable API, a status that is not `completed`, or a
 *     row younger than GITHUB_CLOSE_MIN_AGE_MINUTES: all of those leave the row alone and fall back to the sweep.
 */
export const GITHUB_CLOSE_MIN_AGE_MINUTES = 10;

/**
 * The GitHub run that wrote this row, from the field that names it (27 Dec 2026).
 *
 * Separate from `runIdFromCycleId` on purpose: that one parses the CYCLE id, which names the fire that opened the
 * cycle rather than the fire that wrote the row. Null means the row predates the field, and the caller falls back.
 */
export function runIdFromRowCoverage(row: { per_source_counts?: unknown } | null | undefined): string | null {
  const psc = (row?.per_source_counts ?? null) as Record<string, unknown> | null;
  const coverage = psc && typeof psc === 'object' ? ((psc.coverage ?? null) as Record<string, unknown> | null) : null;
  const raw = coverage && typeof coverage === 'object' ? coverage.github_run_id : null;
  if (typeof raw !== 'string') return null;
  const match = /^(\d{6,})$/.exec(raw.trim());
  return match ? match[1] : null;
}

/** This fire's own GitHub run id, when it is running in Actions. Null on a laptop, and never invented. */
export function fireRunId(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env.GITHUB_RUN_ID ?? '').trim();
  return /^\d{6,}$/.test(raw) ? raw : null;
}

/** This fire's attempt number, so a re-run is distinguishable from the fire it replaced. */
export function fireRunAttempt(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env.GITHUB_RUN_ATTEMPT ?? '').trim();
  return /^\d+$/.test(raw) ? raw : null;
}

/** The GitHub run id inside a cycle id, or null when the row does not carry one. Never guesses. */
export function runIdFromCycleId(cycleId: unknown): string | null {
  if (typeof cycleId !== 'string') return null;
  const match = /^(\d{6,})(?:-(\d+))?$/.exec(cycleId.trim());
  return match ? match[1] : null;
}

export type GithubRunState = { status: string; conclusion: string | null; updatedAt: string | null };

/** GitHub's own answer for one run, or null when it cannot be read. Null means unknown, never "still running". */
export async function fetchGithubRunState(
  runId: string,
  opts: { repo?: string; token?: string; fetchImpl?: typeof fetch } = {}
): Promise<GithubRunState | null> {
  const repo = opts.repo || process.env.GITHUB_REPOSITORY || '';
  const token = opts.token ?? (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '');
  const doFetch = opts.fetchImpl ?? fetch;
  if (!repo || !runId) return null;
  try {
    const res = await doFetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'carrier-hound-ingest',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    if (!data || typeof data.status !== 'string') return null;
    return {
      status: data.status,
      conclusion: typeof data.conclusion === 'string' ? data.conclusion : null,
      updatedAt: typeof data.updated_at === 'string' ? data.updated_at : null,
    };
  } catch {
    return null;
  }
}

/**
 * Close the running rows whose GitHub run concluded. Returns how many were closed.
 *
 * Best effort throughout: an API that will not answer, a row without a cycle id, or a database that cannot take
 * the close must never stop the run that noticed it.
 */
export async function closeRunsGithubSaysAreOver(
  supabase: SupabaseClient | null,
  now: Date = new Date(),
  opts: { tableKnown?: boolean; repo?: string; token?: string; fetchImpl?: typeof fetch } = {}
): Promise<number> {
  const tableKnown = opts.tableKnown ?? hasIngestRunsTable;
  if (!tableKnown || !supabase) return 0;
  const minAge = new Date(now.getTime() - GITHUB_CLOSE_MIN_AGE_MINUTES * 60_000).toISOString();
  let closed = 0;
  try {
    const { data, error } = await supabase
      .from('ingest_runs')
      .select('id,started_at,per_source_counts')
      .eq('status', 'running')
      .lt('started_at', minAge);
    if (error) {
      console.warn(`   running rows not checked against GitHub: ${error.message}`);
      return 0;
    }
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      const cycleId = (row as any)?.per_source_counts?.coverage?.cycle_id;
      // The row's own fire first (27 Dec): the cycle id names the fire that opened the cycle, which for ten rows in
      // every eleven is a fire that ended hours ago. The fallback keeps rows written before the field behaving
      // exactly as they did.
      const runId = runIdFromRowCoverage(row as any) ?? runIdFromCycleId(cycleId);
      if (!runId) continue; // no run id: the 3-hour sweep stays the judge for this row
      const state = await fetchGithubRunState(runId, opts);
      if (!state || state.status !== 'completed') continue;
      const reason = `stale: GitHub run ${runId} concluded ${state.conclusion ?? 'unknown'}; closed by a later run`;
      const finishedAt = state.updatedAt && !Number.isNaN(Date.parse(state.updatedAt)) ? state.updatedAt : now.toISOString();
      const { error: updateError } = await supabase
        .from('ingest_runs')
        .update({ status: 'failed', finished_at: finishedAt, error: reason })
        .eq('id', (row as any).id)
        .eq('status', 'running');
      if (updateError) {
        console.warn(`   running row ${(row as any).id} not closed: ${updateError.message}`);
        continue;
      }
      closed++;
      console.log(`[Run Record] closed running row ${(row as any).id}: ${reason}`);
    }
  } catch (err: any) {
    console.warn(`   running rows not checked against GitHub: ${err?.message || err}`);
    return closed;
  }
  return closed;
}

/** How often a working run refreshes its own ingest_runs heartbeat. Two minutes: one row update, not one per job. */
export const RUN_HEARTBEAT_INTERVAL_MS = 120_000;

/**
 * Row 47: say, from inside the run, that it is still working.
 *
 * The fire guard in .github/workflows/ingest.yml used to judge a run by its age, because the only thing a run
 * wrote was a start row and an end row: an hours-old run that was still writing rows looked exactly like a stuck
 * record, so the guard either started a second run on top of it or ignored it after a fixed bound. Neither is a
 * liveness test. This writes the missing fact - "I was working at HH:MM" - into the run's own row.
 *
 * Cost is one small UPDATE per interval, merged into the coverage the start row already carries, and it is
 * conditional on the row still saying running: a heartbeat that lands after the run wrote its final record
 * matches nothing and cannot overwrite the result. Every failure here is logged and ignored, like every other
 * record this pipeline keeps - a heartbeat that cannot be written must never fail the run it describes.
 */
export async function heartbeatIngestRun(
  supabase: SupabaseClient | null,
  runId: string | null,
  at: string = new Date().toISOString(),
  opts: { tableKnown?: boolean; coverageColumn?: boolean } = {}
): Promise<boolean> {
  const tableKnown = opts.tableKnown ?? hasIngestRunsTable;
  const coverageColumn = opts.coverageColumn ?? hasCoverageColumn;
  if (!tableKnown || !supabase || !runId) return false;
  try {
    // Name only the columns this table actually has (30 Dec 2026). `coverage` is a column in the environments that
    // carry it and NOT in production, where the block lives at per_source_counts.coverage - and a select naming a
    // missing column is a 400, not an empty row. That 400 made this function return false on every call, so no run
    // ever wrote a heartbeat and the guard's liveness rule never saw one: it fell back to age on every fire.
    const columns = coverageColumn ? 'status, coverage, per_source_counts' : 'status, per_source_counts';
    const { data, error } = await supabase
      .from('ingest_runs')
      .select(columns)
      .eq('id', runId)
      .maybeSingle();
    if (error || !data) return false;
    // The run finished between the read and here: its own record is the truth, and it already says so.
    if ((data as any).status !== 'running') return false;
    const base = ((data as any).coverage ?? (data as any).per_source_counts?.coverage ?? {}) as Record<string, unknown>;
    const coverage = { ...base, heartbeat_at: at };
    const patch: Record<string, unknown> = {
      per_source_counts: { ...(((data as any).per_source_counts ?? {}) as Record<string, unknown>), coverage },
    };
    if (coverageColumn) patch.coverage = coverage;
    const { error: updateError } = await supabase
      .from('ingest_runs')
      .update(patch)
      .eq('id', runId)
      .eq('status', 'running');
    if (updateError) {
      console.warn(`   \u26a0\ufe0f ingest_runs heartbeat not written: ${updateError.message || updateError}`);
      return false;
    }
    return true;
  } catch (err: any) {
    console.warn(`   \u26a0\ufe0f ingest_runs heartbeat not written: ${err?.message || err}`);
    return false;
  }
}

/**
/**
 * The coverage a run writes, with the boards it lost at the top of it (20 Dec).
 *
 * The blocked boards used to ride only inside `shard_progress`, and `board_health` only when the self-heal AND
 * board-record paths were both on. A run that lost 27 boards and a run that lost none therefore wrote the same
 * coverage, and the difference had to be reconstructed from a shard list. This writes them whenever there are any,
 * from the shard's own memory when it has one and from the run's source rows when it does not - no flag, no path,
 * nothing to be off.
 */
export interface WatchdogCoverage {
  fired_at: string;
  source_id: string | null;
  grace_minutes: number;
  deadline_minutes: number;
}

export function runCoverageRecord(input: {
  coverage: Record<string, any>;
  shardProgress?: ShardProgress | null;
  sources: readonly SourceStats[];
  expirySkipped?: readonly ExpirySkippedBoard[];
  boardSeenStamped?: readonly BoardSeenStampedBoard[];
  watchdog?: WatchdogCoverage | null;
}): Record<string, any> {
  const fromShard = input.shardProgress?.blocked ?? [];
  const blockedEntries = fromShard.length > 0
    ? fromShard
    : classifyBlocked(input.sources.map(reportSourceRow), null).current;
  // The boards this run read WHOLE (28 Dec 2026). Same absent-not-empty rule as `blocked`, and for the same reason:
  // a run that completed nothing and a run that could not say are different facts, and an empty array would make them
  // look alike. Only rows that actually carry a verdict can appear here, so a run that built no evidence says nothing
  // rather than claiming nothing completed.
  const completedEntries = input.sources
    .filter((row) => row.readComplete === true)
    .map((row) => ({ name: row.sourceName, type: row.type, source_id: row.sourceId, reason: row.readReason ?? null }));
  return {
    ...input.coverage,
    ...(input.shardProgress ? { shard_progress: input.shardProgress } : {}),
    ...(blockedEntries.length > 0 ? { blocked: blockedEntries } : {}),
    ...(completedEntries.length > 0 ? { completed: completedEntries } : {}),
    // The same shape as `blocked`, for the same reason: a per-run decision a reader can query a week later without a
    // log line. Absent means the run had nothing to decline; an empty array would be indistinguishable from a run
    // that could not say, which is the trap `blocked_boards` already documents.
    ...(input.expirySkipped && input.expirySkipped.length > 0 ? { expiry_skipped: input.expirySkipped } : {}),
    // Same rule, same reason: absent means the run stamped nothing, and an empty array would be indistinguishable
    // from a run that could not say.
    ...(input.boardSeenStamped && input.boardSeenStamped.length > 0 ? { board_seen_stamped: input.boardSeenStamped } : {}),
    // Present only when the watchdog fired: a clean run carries no key at all, so "absent" never has to be read as
    // "did not fire" against a value that means something else.
    ...(input.watchdog ? { watchdog: input.watchdog } : {}),
  };
}

/**
 * The run's own account of why its status is what it is (20 Dec).
 *
 * `status` alone could not answer that. It says `warning` when ANY of four conditions held - failed sources, source
 * warnings, a schema-detection error, a degraded feature - and none of the four were stored on the row, so eleven of
 * twelve runs on 20 Dec read `warning` and the word could not tell a clean run from one that had lost 27 boards. This
 * is the two counts and the reasons, carried in the row's JSONB so no column and no migration is needed.
 */
export interface RunRecordSummary {
  /** Sources that recorded a failure this run (`summary.totalFailed`). */
  failed: number;
  /** Source-level warnings (`summary.totalWarnings`). */
  warnings: number;
  /** Boards turned away by a bot challenge or a declared block, counted from the rows rather than guessed. */
  blocked: number;
  /** Which conditions made the status `warning`; empty on a clean run. */
  warning_reasons: string[];
  schema_detection_error: string | null;
  degraded_features: Record<string, string>;
  write_error_budget_exceeded: boolean;
  /**
   * Job updates that hit a lock timeout and were retried after the source loop. Contention on our own table, not the
   * source's data, so it is not a failure and does not enter the write-error budget - but it is counted here so a
   * lock storm is readable in the run row and not only in a job log that expires.
   */
  contended: number;
  /** Of `contended`, the rows still contended at the end-of-shard retry, left unwritten and never charged as failures. */
  still_contended: number;
  /**
   * Boards this run declined to judge for disappearance (22 Dec 2026) because the listing was capped, partial or
   * failed. Declining is correct behaviour and changes no verdict; the number is here so a run that skipped four
   * hundred boards cannot read as a clean success.
   */
  expiry_skipped: number;
}

export function runRecordSummary(
  summary: Pick<IngestionRunSummary, 'sources' | 'totalFailed' | 'totalWarnings' | 'writeErrorBudgetExceeded' | 'expirySkipped'>,
  degraded: { schemaDetectionError?: string | null; degradedFeatures?: Map<string, string> | null } = {}
): RunRecordSummary {
  const failed = Number(summary.totalFailed) || 0;
  const warnings = Number(summary.totalWarnings) || 0;
  const blocked = summary.sources.reduce((acc, row) => acc + (row.blocked || 0), 0);
  const contended = summary.sources.reduce((acc, row) => acc + (row.contended || 0), 0);
  const stillContended = summary.sources.reduce((acc, row) => acc + (row.stillContended || 0), 0);
  const expirySkipped = summary.expirySkipped?.length ?? 0;
  const schemaError = degraded.schemaDetectionError ?? null;
  const features: Record<string, string> = {};
  for (const [feature, reason] of degraded.degradedFeatures ?? []) features[feature] = reason;
  const warningReasons: string[] = [];
  if (failed > 0) warningReasons.push(`${failed} source(s) failed`);
  if (warnings > 0) warningReasons.push(`${warnings} source warning(s)`);
  if (blocked > 0) warningReasons.push(`${blocked} board(s) blocked`);
  if (schemaError) warningReasons.push(`schema detection failed: ${schemaError}`);
  for (const feature of Object.keys(features)) warningReasons.push(`${feature}: ${features[feature]}`);
  return {
    failed,
    warnings,
    blocked,
    // Deliberately not in `warning_reasons` and never added to `warnings`: a contended row is not evidence about the
    // source, and this patch makes the number readable without changing any pass/fail verdict. A reader who wants a
    // verdict on contention decides that from the count.
    contended,
    still_contended: stillContended,
    // Visible, never a verdict: declining to judge a board is the correct answer when its listing could not be
    // trusted, so this stays out of `warning_reasons` and out of `warnings`. A reader who wants to act on it has the
    // count and the board list on the coverage.
    expiry_skipped: expirySkipped,
    warning_reasons: warningReasons,
    schema_detection_error: schemaError,
    degraded_features: features,
    write_error_budget_exceeded: Boolean(summary.writeErrorBudgetExceeded),
  };
}

/**
 * Write this run's row into ingest_runs.
 *
 * Called on the normal path, and from the process-level catch through the failure recorder that main()
 * registers: a run that throws used to write no row at all, so "the pipeline says success but the record
 * table has no row" and "the shard never ran" looked identical. A row that says failed is the most useful
 * row in the table. Insert errors are logged, never swallowed.
 */
export async function recordIngestRun(
  supabase: SupabaseClient | null,
  summary: IngestionRunSummary,
  opts: IngestRunRecordOptions
): Promise<boolean> {
  if (!hasIngestRunsTable || !supabase || opts.isDryRun) return false;
  try {
    const effectiveCycleId = CYCLE_ID || (opts.isShardedRun ? `cycle-${summary.startedAt}` : `standalone-${summary.startedAt}`);
    const coverageData = buildRunCoverage({
      cycleId: effectiveCycleId,
      shardId: SHARD_INDEX,
      shardSource: SHARD_SOURCE,
      totalShards: TOTAL_SHARDS,
      isScheduledRun: opts.isScheduledRun,
      coveredShards: COVERED_SHARDS,
      githubRunId: fireRunId(),
      githubRunAttempt: fireRunAttempt(),
      // The fire's own start, so the cycle's completion estimate is anchored to a time the record can show.
      shardStartedAt: summary.startedAt,
      // The one fact the counter is built from, taken from the record this row is about to carry: did this visit finish
      // its slice? A fire that stopped on the deadline covered its shard and did not finish it, and the counter must
      // not advance on that - which is what it did while it counted declarations instead (28 Dec 2026).
      shardComplete: opts.shardProgress ? opts.shardProgress.complete === true : null,
      previousCycle: await readCycleProgress(
        supabase,
        summary.startedAt,
        cycleShardCount(TOTAL_SHARDS, opts.isScheduledRun)
      ),
    });
    const coverageWithProgress = runCoverageRecord({
      coverage: coverageData,
      shardProgress: opts.shardProgress,
      sources: summary.sources,
      expirySkipped: summary.expirySkipped,
      boardSeenStamped: summary.boardSeenStamped,
      watchdog: opts.watchdog ?? null,
    });
    // One composed summary, used for the printed line and for the row. The blocked payload is the same array the
    // coverage carries, so a reader of either cannot be told a different story from the other.
    const composedSummary = opts.runSummary ?? runRecordSummary(summary, { schemaDetectionError, degradedFeatures });
    const blockedForRow = Array.isArray((coverageWithProgress as any).blocked) ? (coverageWithProgress as any).blocked : [];
    const runRecord: Record<string, any> = {
      started_at: summary.startedAt,
      finished_at: summary.completedAt || new Date().toISOString(),
      duration_seconds: summary.durationSeconds,
      companies_processed: summary.sources.length,
      total_active: summary.totalInserted + summary.totalUpdated,
      total_verified: summary.sources
        .filter((s) => s.type === 'greenhouse' || s.type === 'lever' || s.type === 'ashby')
        .reduce((acc, s) => acc + s.inserted + s.updated, 0),
      per_source_counts: {
        ...summary.sources.reduce(
          (acc, s) => ({ ...acc, [s.sourceId]: s.inserted + s.updated }),
          {}
        ),
        coverage: opts.selfHealOn && opts.boardRecordsOut && Object.keys(opts.boardRecordsOut).length > 0
          ? { ...coverageWithProgress, board_health: opts.boardRecordsOut }
          : coverageWithProgress,
        // Coverage of the AI pass, beside the source coverage it qualifies: rows the model covered and rows
        // that stayed on rules. Present only when the pass was built.
        ...(summary.aiEnrichment ? { ai_enrichment: summary.aiEnrichment } : {}),
        // Why this row's status is what it is. `status` alone cannot distinguish a clean warning from one that lost
        // boards; this is the two counts and the reasons, in the same JSONB so no column is needed.
        summary: composedSummary,
      },
      status: opts.forcedStatus
        ? 'failed'
        // A crossed write-error budget fails the shard (shouldFailShard) and the process exits non-zero, so the row
        // says failed. It used to say warning whenever the run had inserted anything first, which left a status
        // column that disagreed with the job's own exit code.
        : summary.writeErrorBudgetExceeded
          ? 'failed'
          : (summary.totalFailed > 0 || (summary.totalWarnings || 0) > 0 || schemaDetectionError
            || degradedFeatures.size > 0
            // A run that lost boards is not a clean run, however quiet the rest of it was (21 Dec).
            || (summary.totalBlocked || 0) > 0
            ? 'warning'
            : 'success'),
    };
    // Readable without JSONB archaeology (migration 20261221a). Written only when the columns exist, so a database
    // that has not applied the migration still gets its row.
    if (hasRunSummaryColumns) {
      runRecord.total_failed = composedSummary.failed;
      runRecord.total_warnings = composedSummary.warnings;
      runRecord.blocked_boards = blockedForRow;
    }
    // The completed list has its OWN probe and its own migration (20261228c): a database that has applied 20261221a but
    // not this one must still write total_failed, total_warnings and blocked_boards, so the two cannot share a check.
    if (hasCompletedBoardsColumn) {
      runRecord.completed_boards = Array.isArray((coverageWithProgress as any).completed)
        ? (coverageWithProgress as any).completed
        : [];
    }
    const degradedNotes: string[] = [];
    if (claimsDegradedNote) degradedNotes.push(claimsDegradedNote);
    if (schemaDetectionError) degradedNotes.push(`schema detection failed: ${schemaDetectionError}`);
    for (const [feature, reason] of degradedFeatures) degradedNotes.push(`${feature}: ${reason}`);
    if (degradedNotes.length > 0) {
      runRecord.error = `degraded: ${degradedNotes.join('; ')}`.slice(0, 500);
    }
    if (opts.errorNote) {
      runRecord.error = [runRecord.error, opts.errorNote].filter(Boolean).join('; ').slice(0, 500);
    }
    if (hasCoverageColumn) {
      runRecord.coverage = coverageWithProgress;
    }
    if (opts.runId) {
      const { data: updated, error: updateError } = await supabase
        .from('ingest_runs')
        .update(runRecord)
        .eq('id', opts.runId)
        .select('id');
      if (!updateError && Array.isArray(updated) && updated.length > 0) return true;
      console.warn(
        `   \u26a0\ufe0f ingest_runs start row ${opts.runId} could not be updated (${updateError?.message || 'no row matched'}); writing a new row instead.`
      );
    }
    const { error } = await supabase.from('ingest_runs').insert([runRecord]);
    if (error) {
      console.warn(`   \u26a0\ufe0f ingest_runs record NOT written: ${error.message}`);
      return false;
    }
    return true;
  } catch (err: any) {
    console.warn(`   \u26a0\ufe0f ingest_runs record NOT written: ${err?.message || err}`);
    return false;
  }
}

/**
 * Read recent ingest_runs rows once per shard run: the visit-order pass needs the attempt history and the cursor needs
 * the last visit's progress, and both come from the same rows. Best effort: anything unreadable means config order.
 */
async function loadRunHistory(
  supabase: SupabaseClient | null,
  isSharded: boolean,
  dryRun: boolean
): Promise<any[]> {
  if (!isSharded || !supabase || dryRun || !hasIngestRunsTable) return [];
  try {
    const { data, error } = await supabase
      .from('ingest_runs')
      .select('started_at,finished_at,per_source_counts')
      .order('started_at', { ascending: false })
      .limit(VISIT_HISTORY_RUNS);
    if (error || !data) return [];
    return data;
  } catch {
    // ALLOWLISTED: unreadable history means this visit walks its slice in config order, which is the behaviour before
    // either the cursor or the visit order existed. Starting over costs time; resuming from a wrong index costs sources.
    return [];
  }
}

/**
 * The visit evidence a cancelled fire leaves behind (24 Dec 2026).
 *
 * Reads job_fetch_evidence for the boards in this visit's slice over the last EVIDENCE_VISIT_WINDOW_HOURS and returns
 * the rows, newest first. Scoped to the slice on purpose: a shard holds ~1,500 boards, so this is a handful of requests
 * rather than a week of the whole catalogue.
 *
 * Best effort in every direction. No client, a missing table, a failed request or an oversized result all return what
 * was read so far, and the caller's ordering then falls back to the run-row index it has always used. The cost of a
 * failed read here is the behaviour we have today, not a lost visit.
 */
export async function loadEvidenceVisits(
  supabase: SupabaseClient | null,
  slice: readonly { type: string; target: string }[],
  sinceIso: string,
  deps: { chunk?: number; maxRows?: number } = {}
): Promise<{ source: string; board: string; created_at: string }[]> {
  if (!supabase || slice.length === 0) return [];
  const chunkSize = deps.chunk ?? 150;
  const maxRows = deps.maxRows ?? 20_000;
  const boards: string[] = [];
  for (const source of slice) {
    const target = String(source?.target ?? "");
    if (target) boards.push(target);
  }
  const rows: { source: string; board: string; created_at: string }[] = [];
  for (let i = 0; i < boards.length; i += chunkSize) {
    if (rows.length >= maxRows) break;
    const chunk = boards.slice(i, i + chunkSize);
    try {
      const { data, error } = await supabase
        .from("job_fetch_evidence")
        .select("source,board,created_at")
        .gte("created_at", sinceIso)
        .in("board", chunk)
        .order("created_at", { ascending: false });
      if (error || !data) continue;
      for (const row of data as { source?: unknown; board?: unknown; created_at?: unknown }[]) {
        const source = String(row?.source ?? "");
        const board = String(row?.board ?? "");
        const at = String(row?.created_at ?? "");
        if (source && board && at) rows.push({ source, board, created_at: at });
      }
    } catch {
      // ALLOWLISTED: one unreadable chunk means those boards keep the run-row index, which is today's behaviour.
      continue;
    }
  }
  return rows;
}

/**
 * The changed-column counts a source reports, split the way the diagnosis needs them (17 Dec).
 *
 * The run already accumulates a count per compared column and prints the top five per source; nothing kept them, so the
 * one figure that says whether an update write was a real payload change or an unstable field lived only in a job log
 * that expires. This puts all of them in the artifact, biggest first - a long flat tail is a different diagnosis from
 * one column dominating, and the printed top five cannot tell the two apart.
 *
 * `not-live` is a name in the same map: planExistingWrites short-circuits a row that is no longer live with
 * changedColumns: ['not-live'], and it is counted like any other. It is reported on its own, because on a run after a
 * cleanup it can top most sources, and if it does then the write cost is row cleanup rather than an unstable payload -
 * a different fix entirely. Content columns are what remain.
 */
export function changedColumnReport(
  counts: Record<string, number> | undefined,
): { changed_columns?: Record<string, number>; not_live?: number } {
  if (!counts) return {};
  const content = Object.entries(counts)
    .filter(([column]) => column !== 'not-live')
    .sort((a, b) => b[1] - a[1]);
  const notLive = counts['not-live'];
  return {
    ...(content.length > 0 ? { changed_columns: Object.fromEntries(content) } : {}),
    ...(typeof notLive === 'number' && notLive > 0 ? { not_live: notLive } : {}),
  };
}

/**
 * Write the report the run already prints into reports/, so coverage survives the log.
 *
 * The workflow uploads reports/ingest-report.* as an artifact; until this existed the upload step found no files on
 * two consecutive fires and every coverage claim had to be read out of a job log that expires in 90 days.
 */
export function writeIngestReport(summary: IngestionRunSummary, shardProgress: ShardProgress, dir = process.cwd(), previousBlocked: BlockedMemoryEntry[] | null = null): string | null {
  try {
    const reportsDir = path.join(dir, 'reports');
    fs.mkdirSync(reportsDir, { recursive: true });
    // The contention totals, summed from the same rows the report prints (22 Dec): #3145 moved a lock timeout out of
    // `errors`, so without these the artifact of a shard that hit a lock storm reads exactly like a clean one.
    const contended = summary.sources.reduce((acc, row) => acc + (row.contended || 0), 0);
    const stillContended = summary.sources.reduce((acc, row) => acc + (row.stillContended || 0), 0);
    // The boards expiry declined to judge (22 Dec): declining is correct, and a run that declined four hundred of
    // them must not read as a clean one in the artifact either.
    const expirySkipped = summary.expirySkipped ?? [];
    // The boards stamped per job instead of shielded, with why (28 Dec 2026): declining is correct and must still be
    // visible, or a run that stopped shielding two hundred boards reads as a clean one.
    const boardSeenStamped = summary.boardSeenStamped ?? [];
    const boardSeenLine = boardSeenStampedLine(boardSeenStamped);
    const report = {
      cycle_id: CYCLE_ID,
      shard_id: SHARD_INDEX,
      total_shards: TOTAL_SHARDS,
      started_at: summary.startedAt,
      finished_at: summary.completedAt,
      duration_seconds: summary.durationSeconds,
      dry_run: summary.dryRun,
      totals: {
        fetched: summary.totalFetched,
        written: summary.totalInserted + summary.totalUpdated,
        inserted: summary.totalInserted,
        updated: summary.totalUpdated,
        unchanged: summary.totalUnchanged || 0,
        skipped: summary.totalSkipped,
        duplicate_skipped: summary.totalDuplicateSkipped || 0,
        warnings: summary.totalWarnings || 0,
        errors: summary.totalFailed,
        contended,
        still_contended: stillContended,
        expiry_skipped: expirySkipped.length,
      },
      coverage: shardProgress,
      sources: summary.sources.map(reportSourceRow),
    };
    // Three ways a board can produce nothing, kept apart on purpose. A block is the outside world refusing us; a
    // failure is something going wrong on our side or the site's; silence is a board that ran and had no rows. Reading
    // a block as a failure is how thirteen working Rippling boards would have looked dead for a day.
    const { blocked: blockedRows, failed: failedRows, silent: zeroRows } = partitionReportRows(report.sources);
    const contendedRows = report.sources.filter((row) => row.contended > 0);
    const blockedNow = classifyBlocked(report.sources, previousBlocked);
    const jsonPath = path.join(reportsDir, 'ingest-report.json');
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    const md = [
      `# Ingest report${SHARD_INDEX !== null ? ` - shard ${SHARD_INDEX}` : ''}`,
      '',
      `- cycle: ${CYCLE_ID ?? '-'}`,
      `- started: ${summary.startedAt}  finished: ${summary.completedAt}  duration: ${summary.durationSeconds}s`,
      `- sources: ${shardProgress.sources_attempted} of ${shardProgress.slice_size} attempted, ${shardProgress.sources_with_rows} returned rows, ${shardProgress.sources_written} wrote rows, ${shardProgress.sources_left} left${shardProgress.stopped_by ? ` (${shardProgress.stopped_by})` : ''}`,
      `- ${coverageResumeClause(shardProgress.order, shardProgress.next_index)}`,
      `- jobs: fetched ${shardProgress.jobs_fetched}, written ${shardProgress.jobs_written}`,
      '',
      `- blocked: ${summary.totalBlocked || 0} board(s) turned away by a bot challenge - kept in rotation, not counted as failures`,
      `- write contention: ${contended} row(s) hit a lock timeout and were retried after the source loop${stillContended > 0 ? `, ${stillContended} still contended and left` : ''} - contention on our own table, not counted as errors`,
      `- attempted with no rows: ${zeroRows.length} board(s) ran and returned nothing`,
      `- expiry declined: ${expirySkipped.length} board(s) not judged for disappearance (listing capped, partial or failed) - no stored row was expired against them`,
      ...(boardSeenLine ? [boardSeenLine] : []),
      '',
      '| source | type | fetched | written | unchanged | skipped | warnings | errors | blocked |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
      ...report.sources.map((row) => `| ${row.name} | ${row.type} | ${row.fetched} | ${row.written} | ${row.unchanged} | ${row.skipped} | ${row.warnings} | ${row.errors} | ${row.blocked} |`),
      ...(blockedRows.length
        ? ['', '## Blocked (bot challenge - kept in rotation, not a failure)', '',
           blockedNow.noMemory
             ? 'No previous visit to this shard to compare against: nothing is claimed here about how long these have been blocked.'
             : '`declared` is the site saying so (`cf-mitigated: challenge`); `inferred` is a 403/503 behind a cloudflare server header, which is a guess.',
           '', '| source | type | kind | message |', '| --- | --- | --- | --- |',
           ...blockedNow.current.map((entry) => `| ${entry.name} | ${entry.type} | ${entry.kind} | ${(entry.message || '').replace(/\|/g, '/')} |`)]
        : []),
      ...(blockedNow.long.length
        ? ['', '## Blocked long (more than a day, seen at the previous visit too)', '', '| source | type | kind | first seen |', '| --- | --- | --- | --- |',
           ...blockedNow.long.map((entry) => `| ${entry.name} | ${entry.type} | ${entry.kind} | ${entry.firstSeen} |`)]
        : []),
      ...(blockedNow.inferredPersisting.length
        ? ['', '## Blocked, inferred and persisting (the guess may be wrong - worth a look)', '', '| source | type | first seen |', '| --- | --- | --- |',
           ...blockedNow.inferredPersisting.map((entry) => `| ${entry.name} | ${entry.type} | ${entry.firstSeen} |`)]
        : []),
      ...(failedRows.length
        ? ['', '## Failed (an error, not a block)', '', '| source | type | message |', '| --- | --- | --- |',
           ...failedRows.map((row) => `| ${row.name} | ${row.type} | ${(row.error || '').replace(/\|/g, '/')} |`)]
        : []),
      ...(contendedRows.length
        ? ['', '## Write contention (a lock another writer held - not the source\'s data, not an error)', '',
           '| source | type | contended | still contended |', '| --- | --- | --- | --- |',
           ...contendedRows.map((row) => `| ${row.name} | ${row.type} | ${row.contended} | ${row.still_contended} |`)]
        : []),
      ...(expirySkipped.length
        ? ['', '## Expiry declined (the listing could not be trusted, so no row was expired against it)', '',
           '| source | type | reason |', '| --- | --- | --- |',
           ...expirySkipped.slice(0, 200).map((row) => `| ${row.source_key} | ${row.type} | ${row.reason} |`),
           ...(expirySkipped.length > 200 ? [`| ... ${expirySkipped.length - 200} more | | |`] : [])]
        : []),
      ...(boardSeenStamped.length
        ? ['', '## Board seen declined (stamped per job, so no liveness row was written for these)', '', '| source | type | reason |', '| --- | --- | --- |',
           ...boardSeenStamped.slice(0, BOARD_SEEN_STAMPED_CAP).map((row) => `| ${row.source_key} | ${row.type} | ${row.reason} |`),
           ...(boardSeenStamped.length >= BOARD_SEEN_STAMPED_CAP ? [`| ... reasons stop at ${BOARD_SEEN_STAMPED_CAP}; the count above is exact | | |`] : [])]
        : []),
      ...(zeroRows.length
        ? ['', '## Attempted and returned nothing (ran, no rows, no error)', '', '| source | type | fetched | written |', '| --- | --- | --- | --- |',
           ...zeroRows.map((row) => `| ${row.name} | ${row.type} | ${row.fetched} | ${row.written} |`)]
        : []),
      '',
    ];
    fs.writeFileSync(path.join(reportsDir, 'ingest-report.md'), md.join('\n'));
    return jsonPath;
  } catch (err) {
    console.warn(`   \u26a0\ufe0f ingest report NOT written: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function main() {
  // Platform kill switch (admin, runtime, admin_flag_overrides). Fail-open: any read problem runs ingest as usual.
  try {
    if (await runtimeFlagOn("PLATFORM_INGEST_PAUSED")) {
      console.log("[Flag Overrides] PLATFORM_INGEST_PAUSED is on: ingest exits without fetching. A run already in progress is not stopped.");
      return;
    }
  } catch {
    // ALLOWLISTED: the kill switch failing open means run ingest. Silence is the correct behaviour,
    // not a degraded feature - there is nothing a reader would act on.
  }

  resetHeartbeatRetryBudget();  // one budget per run, shared across sources
  const startTime = Date.now();
  console.log(`\n======================================================`);
  console.log(`🚀 CareerMonke Large-Scale Storage-Optimized Ingestion`);
  console.log(`======================================================`);
  console.log(`Mode: ${isDryRun ? 'DRY RUN (No writes)' : 'LIVE PRODUCTION'}`);
  console.log(`Config Source: ${configCustom || (isScheduledRun ? 'companies-scheduled.json' : isSeedRun ? 'companies-seed.json' : 'sources.json')}`);
  console.log(`Max Run Job Cap: ${MAX_RUN_JOBS}`);
  console.log(`Concurrency: ${CONCURRENCY} workers`);
  if (TOTAL_SHARDS && SHARD_INDEX !== null) console.log(`Shard: [${SHARD_INDEX + 1}/${TOTAL_SHARDS}]`);
  if (OFFSET > 0) console.log(`Offset: Skipping first ${OFFSET} companies`);
  if (MAX_SOURCES_LIMIT) console.log(`Limit: Processing up to ${MAX_SOURCES_LIMIT} companies`);
  if (sourceFilter) console.log(`Filter: Single Source [${sourceFilter}]`);
  console.log(`Time: ${new Date().toISOString()}\n`);

  const supabase = getSupabaseClient();
  if (supabase && !isDryRun) {
    await detectSchemaCapabilities(supabase);
    // Counters are process-wide; a run's line must describe this run.
    resetBulkUpdateStats();
  }

  if (isCleanupOnly) {
    if (!supabase) {
      if (isDryRun) {
        console.warn('⚠️ [Cleanup] Supabase credentials not found in env; skipping cleanup in offline DRY-RUN mode.');
        return;
      }
      console.error('Cleanup requires valid Supabase credentials.');
      process.exit(1);
    }

    let recentRuns: any[] = [];
    if (supabase) {
      try {
        const columns = hasCoverageColumn
          ? 'started_at,finished_at,status,per_source_counts,coverage'
          : 'started_at,finished_at,status,per_source_counts';
        const { data, error } = await supabase
          .from('ingest_runs')
          .select(columns)
          .order('finished_at', { ascending: false })
          .limit(50);
        if (data && !error) recentRuns = data;
      } catch {
        // ALLOWLISTED: no recent-run history means every source runs. That is the safe direction and it
        // costs nothing but duplicate work.
      }
    }

    const safetyCheck = shouldPerformUnseenCleanup({
      isScheduled: isScheduledRun,
      isSeed: isSeedRun,
      sourceFilter,
      capArgPresent: capArgIdx !== -1,
      capValue: MAX_RUN_JOBS,
      expectedShards: TOTAL_SHARDS ?? (isScheduledRun ? 12 : 6),
      runs: recentRuns,
      // The caller's own cycle id counts only when it names a COMPLETE cycle (an ingest run judging the rotation it
      // just closed). A cleanup-only run passes its own synthetic id, which no ingest run can carry - that filter
      // found nothing on every run and the check reported "received 0 shards" whatever ingest did (23 Dec 2026).
      cycleId: CYCLE_ID,
    });

    const skipUnseen = !safetyCheck.allowed;
    if (skipUnseen) {
      console.warn(`⚠️ [Cleanup Safety] Global unseen expiration SKIPPED: ${safetyCheck.reason}`);
    } else {
      console.log(`✅ [Cleanup Safety] Global unseen expiration ENABLED: ${safetyCheck.reason}`);
    }

    const cleanupResult = await runJobCleanup(supabase, {
      dryRun: isDryRun,
      skipUnseenCheck: skipUnseen,
    });
    // A cleanup that half-ran is a failed run. Until 18 Dec 2026 this path printed "Cleanup complete" whatever the
    // queries answered, so a timeout was one line in a log and the workflow showed green over 196,000 untouched rows.
    if (cleanupResult.failures.length > 0) {
      for (const failure of cleanupResult.failures) {
        console.error(`❌ [Cleanup] stage failed: ${failure.stage} - ${failure.message}`);
      }
      console.error(
        `\n❌ Cleanup incomplete: ${cleanupResult.failures.length} stage(s) failed. ` +
          `This run is a failure, not a partial success - the rows those stages cover were not handled.`
      );
      process.exitCode = cleanupExitCode(cleanupResult);
      return;
    }
    console.log(`\n🎉 Cleanup complete.`);
    return;
  }

  // Before any source is fetched: the row that says this run is happening. Fail-open, like every other record here.
  let lastRunHeartbeatAt = 0;
  const runRowId = await insertRunStart(supabase, {
    startedAt: new Date(startTime).toISOString(),
    isDryRun,
    isShardedRun,
    isScheduledRun,
  });

  let sources = loadSourcesConfig();
  if (sourceFilter) {
    sources = sources.filter((s) => s.id === sourceFilter || s.target === sourceFilter);
    if (sources.length === 0) {
      console.error(`❌ Source with id or target "${sourceFilter}" not found in config.`);
      process.exit(1);
    }
  }

  // Authority Tier Sorting: Process Tier 1 (authoritative ATS) before Tier 2 (aggregators/feeds)
  sources.sort((a, b) => {
    const aTier = isAtsSource(a.type) ? 0 : 1;
    const bTier = isAtsSource(b.type) ? 0 : 1;
    return aTier - bTier;
  });

  // Source-level rotation, then a weighted interleave of the tiers (owner 10 Dec). The shard cut is a time
  // cut, so without a rotation every run restarted at the same first source and the tail of each tier was
  // never attempted. Rotating inside a tier alone was not enough: ATS boards sort first and the ATS tier is
  // longer than a run gets through, so the aggregator tier at the end was never reached in any run. The
  // interleave puts one aggregator after every four ATS boards, which keeps ATS ahead while letting the
  // aggregators be reached; the phase comes from the run id so a cancelled run can be reasoned about.
  sources = buildRunOrder(sources, {
    rotation: rotationPhase(process.env),
    shards: TOTAL_SHARDS && TOTAL_SHARDS > 0 ? TOTAL_SHARDS : 1,
    isAts: (s) => isAtsSource(s.type),
  });

  // Shard partitioning: balanced modulo partition across total shards
  if (TOTAL_SHARDS && TOTAL_SHARDS > 1 && SHARD_INDEX !== null && SHARD_INDEX >= 0 && SHARD_INDEX < TOTAL_SHARDS) {
    // The slice is chosen by the source's own id, not by its position in this list: the list above has just been
    // re-ordered by a rotation phase taken from the run number, and a config edit shifts every index after it, so a
    // positional cut re-dealt the catalogue between fires. Measured on 20 Dec: twelve full shard runs wrote 14,716
    // source keys for only 10,931 distinct sources, so about 3,800 writes in one cycle were a source another shard had
    // already written while other sources went unvisited. partitionSources is where that rule lives, and it is tested
    // as the partition rather than as a string in this file.
    sources = partitionSources(sources, SHARD_INDEX, TOTAL_SHARDS);
  }

  if (OFFSET > 0 || (MAX_SOURCES_LIMIT && MAX_SOURCES_LIMIT > 0)) {
    sources = sources.slice(OFFSET, MAX_SOURCES_LIMIT ? OFFSET + MAX_SOURCES_LIMIT : undefined);
  }

  // Coverage accounting (12 Dec 2026, visit order 13 Dec 2026). The slice comes from a fixed config file, so a cap or
  // a deadline that cuts the work list used to cost the tail in every future cycle. Two mechanisms answer that, and
  // only one of them runs: with the visit order on, the slice is re-ordered never-attempted first then longest wait,
  // and a cut run's leftovers are the next run's head by construction; with it off, the cursor in
  // ingest_runs.per_source_counts.coverage.shard_progress records where this visit stopped. Both live in rows this
  // code already writes, so they survive a deploy and need no migration.
  const sliceIds = sources.map((s) => s.id);
  const runHistory = await loadRunHistory(supabase, isShardedRun, isDryRun);
  const VISIT_ORDER_ON = visitOrderEnabled(process.env[INGEST_VISIT_ORDER_FLAG]);
  let orderedByVisitAge = false;
  let unvisitedPromoted = 0;
  let unvisitedDeferred = 0;
  let deferredQueue: Array<{ id: string; deferred: number }> = [];
  let resumeAt = 0;
  if (VISIT_ORDER_ON && runHistory.length > 0) {
    // Never attempted first, then longest wait. The cursor is not used here: it resumes at a position in an order that
    // no longer exists, and the ordering itself is what carries a cut run's leftovers into the next visit.
    const lastVisited = buildVisitIndex(runHistory);
    // A cancelled fire writes no run row, so everything it read is missing from the index above and looks unvisited to
    // this visit - the whole slice gets re-walked from the same place. The evidence table survives cancellation, so the
    // boards that fire read are recovered from it and merged in before anything is ordered (24 Dec 2026).
    try {
      const evidenceRows = await loadEvidenceVisits(
        supabase,
        sources,
        new Date(Date.now() - EVIDENCE_VISIT_WINDOW_HOURS * 3600_000).toISOString()
      );
      const recovered = mergeEvidenceVisits(lastVisited, evidenceRows, evidenceKeyIndex(sources));
      if (recovered > 0) {
        console.log(
          `   [Visit Order] ${recovered} source(s) in this slice were read by a run that left no run row (cancelled or killed); their evidence ordered them instead.`
        );
      }
    } catch (evidenceVisitErr: any) {
      // ALLOWLISTED: the run-row index alone is the behaviour before this read existed.
      console.warn(`   [Visit Order] evidence read skipped: ${evidenceVisitErr?.message ?? evidenceVisitErr}`);
    }
    // What the previous visit to this shard deferred, so a source's wait is a number carried across visits rather than
    // a fresh draw from config order every time (22 Dec).
    const carryOver = deferredQueueFrom(runHistory, SHARD_INDEX);
    const promotion = promoteNeverVisited(sources, lastVisited, NEVER_VISITED_BUDGET_SECONDS, carryOver);
    const visited = sources.filter((s) => lastVisited.has(s.id));
    sources = [...promotion.promoted, ...orderSliceByVisitAge(visited, lastVisited), ...promotion.deferred];
    orderedByVisitAge = true;
    unvisitedPromoted = promotion.promoted.length;
    unvisitedDeferred = promotion.deferred.length;
    deferredQueue = promotion.queue;
    const oldest =
      visited.length > 0
        ? visited.map((s) => lastVisited.get(s.id) as string).reduce((a, b) => (a < b ? a : b))
        : null;
    const neverAttempted = promotion.promoted.length + promotion.deferred.length;
    // How much of this visit's promotion was forced by the deferral bound rather than by the budget: the number that
    // says whether the backlog is draining or the queue is just being walked.
    const forced = promotion.promoted.filter((s) => (carryOver.get(s.id) ?? 0) >= DEFERRALS_BEFORE_UNCONDITIONAL).length;
    console.log(
      `[Visit Order] ON: ${neverAttempted} of ${sliceIds.length} sources in shard ${SHARD_INDEX} have not been attempted in the last ${runHistory.length} runs (${carryOver.size} carried over from the last visit; ${forced} of the promotions below are past their second deferral and went regardless of the budget). ${promotion.promoted.length} go first for an estimated ${promotion.seconds} s of detail and list work (${NEVER_VISITED_BUDGET_SECONDS} s budget), ${promotion.deferred.length} defer to a later rotation; then the rest longest-wait-first (oldest attempt in this slice: ${oldest ?? 'none'}).`
    );
    if (promotion.queue.length > DEFERRED_QUEUE_LIMIT) {
      console.warn(
        `[Visit Order] this visit deferred ${promotion.queue.length} sources, past the ${DEFERRED_QUEUE_LIMIT} that used to be a truncation point: every count is recorded, so no source restarts its wait.`
      );
    }
    if (promotion.deferred.length > 0) {
      const rotations = Math.ceil(neverAttempted / Math.max(1, promotion.promoted.length));
      console.log(
        `[Visit Order] ${promotion.deferred.length} never-visited sources deferred: at this budget the unvisited queue clears over about ${rotations} visits to this shard.`
      );
    }
  } else {
    if (visitOrderFallback(VISIT_ORDER_ON, runHistory.length)) {
      // Asked for and not applied: without this line the log cannot tell "ordered" from "order requested, no history".
      console.warn(
        `[Visit Order] ON but not applied: no readable ingest_runs history for shard ${SHARD_INDEX}, so this visit walks its slice in config order and resumes from the cursor.`
      );
    }
    const shardCursor = pickShardCursor(runHistory, SHARD_INDEX);
    resumeAt = resumeIndexFromCursor(sliceIds, shardCursor.lastSourceId);
    if (resumeAt > 0) {
      if (shardCursor.sliceSize !== null && shardCursor.sliceSize !== sliceIds.length) {
        console.log(`[Shard Cursor] the visit at ${shardCursor.from} saw ${shardCursor.sliceSize} sources in shard ${SHARD_INDEX} and this one has ${sliceIds.length}; resuming after the last source it attempted, which is at ${resumeAt} today.`);
      } else {
        console.log(`[Shard Cursor] shard ${SHARD_INDEX} resumes at source ${resumeAt} of ${sliceIds.length}, where the visit at ${shardCursor.from} stopped.`);
      }
      sources = sources.slice(resumeAt);
    } else if (shardCursor.lastSourceId) {
      console.warn(`[Shard Cursor] shard ${SHARD_INDEX} stopped last time at ${shardCursor.lastSourceId}, which is not in today's slice; starting at the top rather than resuming at a shifted index.`);
    }
    if (!VISIT_ORDER_ON) console.log(`[Visit Order] OFF (${INGEST_VISIT_ORDER_FLAG}): this visit walks its slice in config order.`);
  }
  // The work this run has to do, measured before paused sources are dropped: that is the list the cap must cover.
  const sliceWorkSize = sources.length;
  const workIds = sources.map((s) => s.id);
  const capArgPresent = capArgIdx !== -1;
  const runJobCap = effectiveRunJobCap(MAX_RUN_JOBS, sliceWorkSize, { capArgPresent });
  if (runJobCap > MAX_RUN_JOBS) {
    console.log(`[Run Cap] --cap ${MAX_RUN_JOBS} cannot cover this shard: ${sliceWorkSize} sources at the measured ${JOBS_PER_SOURCE_MEASURED} jobs per source needs ${Math.ceil(sliceWorkSize * JOBS_PER_SOURCE_MEASURED)}. Using ${runJobCap} so the shard can finish instead of dropping its tail.`);
  } else if (capArgPresent && MAX_RUN_JOBS !== WORKFLOW_DEFAULT_RUN_CAP && sliceWorkSize > 0) {
    console.warn(`[Run Cap] --cap ${MAX_RUN_JOBS} was asked for explicitly and is kept exactly: this run will stop at ${MAX_RUN_JOBS} jobs and leave the rest of its ${sliceWorkSize}-source slice for the next visit, which resumes from where this one stops.`);
  }
  const deadlineAt = Date.now() + RUN_DEADLINE_MINUTES * 60_000;
  let stoppedBy: 'cap' | 'deadline' | null = null;
  let sourcesAttempted = 0;
  const attemptedIds: string[] = [];
  /** The deadline watchdog (22 Dec). Held so the run that finishes normally can disarm it before it writes. */
  let runWatchdog: ReturnType<typeof setTimeout> | null = null;
  /**
   * When the watchdog fired, and the source it named (27 Dec). Held so a run that records itself afterwards can say
   * what happened instead of leaving the watchdog's "did not return" standing beside its own status. An object rather
   * than a nullable binding: the write happens in a timer callback, which control-flow analysis cannot see, so a
   * nullable `let` reads as `null` - and every field off it as `never` - at the point the run records itself.
   */
  const runWatchdogFire: { firedAt: string | null; sourceId: string | null } = { firedAt: null, sourceId: null };
  /** The same firing, in the shape the row carries. Absent until the watchdog fires, and absent on a clean run. */
  const watchdogCoverage = (): WatchdogCoverage | null =>
    runWatchdogFire.firedAt
      ? {
          fired_at: runWatchdogFire.firedAt,
          source_id: runWatchdogFire.sourceId,
          grace_minutes: RUN_WATCHDOG_GRACE_MINUTES,
          deadline_minutes: RUN_DEADLINE_MINUTES,
        }
      : null;

  // Admin-paused source types (source_controls). Fail open: any read problem means nothing is paused.
  try {
    const paused = await loadPausedSources(supabase);
    const split = partitionPaused(sources, paused);
    if (split.skipped.length > 0) {
      console.log(`[Source Controls] Paused by admin: ${Array.from(paused).join(', ')}. Skipping ${split.skipped.length} source(s).`);
      sources = split.run;
    }
  } catch {
    // ALLOWLISTED: if the admin pause list cannot be read, run every source. Running a paused source is
    // recoverable; silently skipping a live one is not.
  }

  console.log(`Found ${sources.length} active sources to process.\n`);

  // Batched bookkeeping for ATS boards. Doing the company lookup, board health write and
  // disappearance scan per source cost four to five database round trips for every board; once
  // 9,094 boards became employer ATS sources that queueing pushed shards past the 75-minute job
  // timeout. These are queued and flushed in batches instead, with the guards unchanged.
  const INGEST_FLUSH_EVERY = 200;
  const healthQueue: BoardHealth[] = [];
  const detectQueue: DisappearanceCheck[] = [];
  // Board-seen (22 Dec 2026): the boards whose unchanged ids are held for the flush instead of stamped here.
  const boardSeenQueue: BoardSeenEntry[] = [];
  let companyState: CompanyPrefetch = { slugIndex: new Map(), boardRows: new Map() };
  if (supabase && !isDryRun) {
    try {
      companyState = await prefetchCompanyState(supabase, sources);
    } catch (err: any) {
      // A transient companies/company_boards error must cost the index, not the shard. Everything below
      // tolerates an empty index: rows are only written for boards the prefetch saw, so the bookkeeping is
      // skipped for this shard and the next one fills it in. This used to sit inside a per-board try/catch
      // returning null, where the same error cost one board; throwing here would abort before a job is written.
      console.warn(`   \u26a0\ufe0f Company prefetch warning: ${err.message}`);
    }
  }
  let flushInFlight: Promise<void> | null = null;

  async function flushIngestBookkeeping(): Promise<void> {
    if (!supabase || isDryRun) return;
    const health = healthQueue.splice(0, healthQueue.length);
    const checks = detectQueue.splice(0, detectQueue.length);
    const boardSeenEntries = boardSeenQueue.splice(0, boardSeenQueue.length);
    if (health.length === 0 && checks.length === 0 && boardSeenEntries.length === 0) return;
    try {
      if (health.length > 0) await flushBoardHealth(supabase, health, companyState);
    } catch (err: any) {
      recordDegradation('board tracking', err);
    }
    for (const c of checks) {
      // Named, because an unnamed skip line cannot be acted on: the 22 Dec runs printed 248 of them and there was no
      // way to tell which boards they were.
      if (c.skipReason === 'empty') {
        console.log(`   \ud83d\udee1\ufe0f [Destructive Safety] ${c.atsType}/${c.target} returned 0 jobs. Skipping disappearance detection to preserve active jobs.`);
      } else if (c.skipReason === 'incomplete') {
        console.log(`   \ud83d\udee1\ufe0f [Destructive Safety] ${c.atsType}/${c.target} had an incomplete or capped fetch. Skipping disappearance detection.`);
      }
    }
    // Board-seen first, and it decides per board (22 Dec 2026). A board the board-seen pass could not judge comes back
    // as 'stamp': its jobs are stamped and it is handed to the old expiry path below, unchanged. A board it judged is
    // NOT in that list, so nothing is expired twice and no board is judged by two different rules in one flush.
    const legacyChecks: DisappearanceCheck[] = [];
    const boardSeenByCheck = new Map<DisappearanceCheck, BoardSeenEntry>();
    for (const entry of boardSeenEntries) boardSeenByCheck.set(entry.check, entry);
    for (const c of checks) {
      const entry = boardSeenByCheck.get(c);
      if (!entry) {
        legacyChecks.push(c);
        continue;
      }
      try {
        const outcome = await applyBoardSeen(supabase, entry);
        if (outcome.mode === 'board') {
          summary.cleanup.markedExpired += outcome.expired;
        } else {
          // The reason was computed and then dropped until 28 Dec: without this, a board that stopped being shielded
          // and a board that stopped being read both arrive as "stamped", and neither can be found by query.
          summary.boardSeenStamped = boardSeenStampRecord(summary.boardSeenStamped, c, outcome);
          legacyChecks.push(c);
        }
      } catch (err: any) {
        // A throw here is a board we cannot judge; the old path still can, so hand it over rather than losing it.
        console.warn(`   \u26a0\ufe0f [Board Seen] ${c.atsType}/${c.target}: ${err?.message || err}; using the per-job path.`);
        recordDegradation('board seen', err);
        legacyChecks.push(c);
      }
    }
    // Board-seen entries the loop above cannot reach: every non-ATS board, whose check is deliberately not in
    // `checks` because expiry stays ATS-only. Without this pass those entries are spliced off the queue and dropped,
    // which is a shield row that is never written while the code reads as though it is.
    for (const entry of boardSeenEntriesOutsideChecks(boardSeenEntries, checks)) {
      try {
        const outcome = await applyBoardSeen(supabase, entry);
        if (outcome.mode === 'board') summary.cleanup.markedExpired += outcome.expired;
        else summary.boardSeenStamped = boardSeenStampRecord(summary.boardSeenStamped, entry.check, outcome);
      } catch (err: any) {
        console.warn(`   \u26a0\ufe0f [Board Seen] ${entry.check.atsType}/${entry.check.target}: ${err?.message || err}; no shield row written.`);
        recordDegradation('board seen', err);
      }
    }
    try {
      const expiry = hasSourceIdColumn
        ? await expireDisappeared(supabase, legacyChecks)
        : { expired: await expireDisappearedLegacy(supabase, legacyChecks), skipped: [] as ExpirySkippedBoard[] };
      summary.cleanup.markedExpired += expiry.expired;
      // The boards expiry declined to judge ride on the run, not only in the log (22 Dec): a run that skipped four
      // hundred boards and a run that found nothing to expire must not read the same.
      if (expiry.skipped.length > 0) summary.expirySkipped = [...(summary.expirySkipped ?? []), ...expiry.skipped];
    } catch (err: any) {
      recordDegradation('expiry', err);
    }
  }

  async function maybeFlushBookkeeping(force = false): Promise<void> {
    if (!supabase || isDryRun) return;
    if (!force && healthQueue.length + detectQueue.length < INGEST_FLUSH_EVERY) return;
    if (flushInFlight) {
      await flushInFlight;
      return;
    }
    flushInFlight = flushIngestBookkeeping().finally(() => {
      flushInFlight = null;
    });
    await flushInFlight;
  }


  // Per-board self-healing (BOARD_SELF_HEAL_ENABLED, default OFF). With the flag off none of this runs.
  const SELF_HEAL_ON = selfHealEnabled(process.env[BOARD_SELF_HEAL_FLAG]);
  const selfHealCfg = loadSelfHealConfig(process.env);
  const boardHistory: Record<string, BoardRecord> = {};
  const boardRecordsOut: Record<string, BoardRecord> = {};
  if (SELF_HEAL_ON) {
    // Fail open: unreadable history means every board simply runs.
    try {
      if (supabase) {
        const { data, error } = await supabase
          .from('ingest_runs')
          .select('per_source_counts,finished_at')
          .order('finished_at', { ascending: false })
          .limit(300);
        if (data && !error) Object.assign(boardHistory, readBoardHistory(data));
      }
    } catch {
      // history unavailable: all boards run
    }
    console.log(`[Self-Heal] ON: attempts=${selfHealCfg.maxAttempts}, quarantine after ${selfHealCfg.quarantineAfter} consecutive failed runs, re-probe every ${selfHealCfg.probeEveryHours}h; ${Object.keys(boardHistory).length} boards have prior failure state.`);
  }

  const summary: IngestionRunSummary = {
    startedAt: new Date(startTime).toISOString(),
    completedAt: '',
    durationSeconds: 0,
    dryRun: isDryRun,
    totalFetched: 0,
    totalInserted: 0,
    totalUpdated: 0,
    totalSkipped: 0,
    totalFailed: 0,
    sources: [],
    cleanup: { markedExpired: 0, permanentlyDeleted: 0 },
  };

  activeRunRecord = async (override?: RunRecordOverride) => {
    // The row says when this write happened, not when the summary was last touched. The watchdog writes at its own
    // instant and a run that finishes twenty minutes later still records its real completion time: the override is
    // applied to a copy, so the live summary is never frozen at the watchdog's clock (22 Dec).
    const { completedAt, durationSeconds } = runRecordCompletion(summary, override, () =>
      Math.round((Date.now() - startTime) / 1000)
    );
    await recordIngestRun(supabase, { ...summary, completedAt, durationSeconds }, {
      isDryRun,
      isShardedRun,
      isScheduledRun,
      boardRecordsOut,
      selfHealOn: SELF_HEAL_ON,
      forcedStatus: 'failed',
      runId: runRowId,
      errorNote: override?.errorNote,
      watchdog: watchdogCoverage(),
    });
  };

  // The deadline stops the next source from starting; it never interrupts the one in flight, so a run that hangs past
  // it is always hung on the last source it started. Without this, that run is killed by the 120-minute job timeout
  // with its ingest_runs row still `running`, and a row that says running cannot tell a shard that is working from one
  // that is gone (22 Dec). The timer drives the same writer the fatal path uses, so the row it leaves is the same row
  // with the same fields, and it names the source in flight so the hang is visible where it happened.
  if (supabase && !isDryRun) {
    const watchdogDelayMs = runWatchdogDelayMs(deadlineAt, RUN_WATCHDOG_GRACE_MINUTES, Date.now());
    runWatchdog = setTimeout(() => {
      runWatchdog = null;
      const firedAt = new Date().toISOString();
      const sourceInFlight = attemptedIds.length > 0 ? attemptedIds[attemptedIds.length - 1] : null;
      runWatchdogFire.firedAt = firedAt;
      runWatchdogFire.sourceId = sourceInFlight;
      const note = runWatchdogNote({
        graceMinutes: RUN_WATCHDOG_GRACE_MINUTES,
        deadlineMinutes: RUN_DEADLINE_MINUTES,
        lastSourceId: sourceInFlight,
      });
      console.warn(`   \u23f1\ufe0f [Run Watchdog] ${note}`);
      // Not awaited: the source in flight is what is holding the process, and the write has to land before the job
      // timeout kills it. A failure to write is reported and nothing else: the run is already lost at this point.
      void activeRunRecord?.({ completedAt: new Date().toISOString(), durationSeconds: Math.round((Date.now() - startTime) / 1000), errorNote: note })
        .catch((err: any) => console.warn(`   \u26a0\ufe0f [Run Watchdog] the row was NOT written: ${err?.message || err}`));
    }, watchdogDelayMs);
    // A timer is not a reason to keep a finished process alive: the run's own work decides when the process exits.
    runWatchdog.unref?.();
    console.log(
      `[Run Watchdog] armed for ${new Date(Date.now() + watchdogDelayMs).toISOString()}: ${RUN_WATCHDOG_GRACE_MINUTES} min after the ${RUN_DEADLINE_MINUTES}-minute source deadline, the row says failed instead of staying running.`
    );
  }

  // Row 25 raw source snapshots (migration 20261130a): off unless RAW_SOURCE_SNAPSHOTS_ENABLED=true, live runs only.
  // Results go to the run log only; they never change job writes, stats, ingest_runs or the exit code.
  const snapshotCfg = rawSnapshotConfig();
  const snapshotsOn = snapshotCfg.enabled && Boolean(supabase) && !isDryRun;
  const snapshotTotals = emptySnapshotTotals();

  // In-run dedupe by requisition identity (same source+id, or apply URL held by another source)
  const seenRequisitions = new RequisitionTracker();
  let totalAccumulatedJobs = 0;

  async function processSource(source: SourceConfig, sourceIndex: number): Promise<void> {
    // What the gate costs this source (29 Dec 2026). `write_ms` says how long its writes took; it cannot say how much
    // of the single writer it consumed, because the pool runs two sources at once and a process-global counter would
    // merge them. The store is per async context, so each source's own statements land in its own scope.
    const gateScope: { statements: number; waitMs: number } = { statements: 0, waitMs: 0 };
    jobsWriteScope.enterWith(gateScope);
    // Neither ceiling interrupts a source that has started: it is fetched, written and counted, and only the next
    // source is refused. That is what stops a cut run from dying mid-board with rows already in hand.
    if (totalAccumulatedJobs >= runJobCap) {
      stoppedBy = stoppedBy ?? 'cap';
      return;
    }
    if (Date.now() >= deadlineAt) {
      stoppedBy = stoppedBy ?? 'deadline';
      return;
    }
    sourcesAttempted++;
    attemptedIds.push(source.id);

    const stats: SourceStats = {
      sourceId: source.id,
      sourceName: source.name,
      type: source.type,
      fetched: 0,
      normalized: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      failed: 0,
    };

    console.log(`[${sourceIndex + 1}/${sources.length}] ▶ Processing [${source.type.toUpperCase()}] ${source.name}...`);

    let boardProbe = false;
    if (SELF_HEAL_ON) {
      const decision = decideBoard(boardHistory[source.id], new Date().toISOString(), selfHealCfg);
      if (decision.action === 'skip') {
        // Still red/quarantined and visible: state is re-emitted into this run's record, nothing is hidden or deleted.
        boardRecordsOut[source.id] = carryForward(boardHistory[source.id], new Date().toISOString());
        console.warn(`   🔴 [Self-Heal] ${source.name} is QUARANTINED (${boardHistory[source.id].consecutiveFailures} consecutive failed runs); skipped, next re-probe ${decision.nextProbeAt}.`);
        // Recorded as a visit, with no rows (22 Dec). This returned after the source was counted as attempted and
        // before the stats were recorded, so no key reached per_source_counts, the visit index never saw the board,
        // and it stayed never-visited forever - taking a promotion slot and up to 36 s of the never-visited budget on
        // every visit to its shard. Quarantine is a deliberate skip; a deliberate skip should leave the queue.
        summary.sources.push(stats);
        return;
      }
      boardProbe = decision.probe;
      if (boardProbe) console.log(`   🔁 [Self-Heal] re-probing quarantined board ${source.name}.`);
    }

    const sourceStartedAt = new Date().toISOString();
    // Where this source's time went, in the units the summary line reports it. Fetch is everything up to the board
    // having answered; write is everything after that until the summary is printed. Nothing else changes: these are
    // two Date.now() reads and one subtraction, and no call is added or moved.
    const sourceStartMs = Date.now();
    let sourceFetchMs: number | null = null;
    // Where the rest of the source's time went, as offsets from sourceStartMs on the summary line. write_ms is a
    // residual (total minus fetch), so on its own it cannot say whether a source's cost was the identity lookup, the
    // heartbeat touch or everything after them - 23 Dec 2026 a fire was read as "6.3s of write per source" when the
    // number was subtraction, and the split had to be inferred from hop counts. These two marks make it arithmetic:
    //   t_lookup_ms - fetch_ms  = the identity lookup (one select per 100 ids)
    //   t_touch_ms  - t_lookup_ms = planning plus the heartbeat statement
    //   write_ms    - t_touch_ms  = everything after the touch (detail persist, company resolution, evidence)
    // Log only: two Date.now() reads, no call added, moved or awaited differently.
    let markLookupMs: number | null = null;
    let markTouchMs: number | null = null;
    try {
      const sourceAdapter = getAdapter(source.type);
      if (!sourceAdapter) {
        throw new Error(`No adapter implemented for source type: ${source.type}`);
      }
      // Row 25: with snapshots off this is the unchanged adapter.
      const capture = snapshotsOn ? createRawCapture() : null;
      const adapter = capture ? withRawCapture(sourceAdapter, capture) : sourceAdapter;

      // Degradation is reported inside preloadKnownJobs, so the two cannot drift apart.
      const fetchCtx = await prepareFetchContext(adapter, supabase, source, stats);
      // Row 46: the instant this run started reading the board. Every write this source makes is stamped with it,
      // so two overlapping runs are ordered by when their DATA was read rather than by when each got around to
      // writing. Captured once, before the fetch, and never re-read: a retry that re-fetches later is still this
      // run's first read of the board, and the earlier stamp is the conservative one.
      const sourceFetchedAt = new Date().toISOString();
      let rawJobs: NormalizedJob[];
      if (!SELF_HEAL_ON) {
        rawJobs = await fetchRawJobsRaced(adapter, source, fetchCtx);
        // Bodies this fetch paid a request for. The set records which of them landed, so the run can report the
        // difference instead of counting a dropped body as "fetched" and saying nothing more.
        stats.detailFetchedIds = fetchCtx?.report?.detailFetchedIds ?? [];
        if (stats.detailFetchedIds.length > 0) stats.writtenSourceJobIds = new Set<string>();
      } else {
        try {
          // A probe is a single attempt; a normal run retries transient errors with backoff (same polite fetch path, same UA and rate limits).
          const attemptsCfg = boardProbe ? { ...selfHealCfg, maxAttempts: 1 } : selfHealCfg;
          const res = await retryWithBackoff(
            () => fetchRawJobsRaced(adapter, source, fetchCtx),
            attemptsCfg,
            { onRetry: ({ attempt, delayMs, error }) => console.warn(`   ↻ [Self-Heal] ${source.name} attempt ${attempt} failed (${error instanceof Error ? error.message : String(error)}); retrying in ${delayMs}ms.`) }
          );
          rawJobs = res.value;
          const prevRec = boardHistory[source.id];
          if (prevRec && prevRec.consecutiveFailures > 0) console.log(`   🟢 [Self-Heal] ${source.name} recovered after ${prevRec.consecutiveFailures} failed run(s); back to healthy.`);
          // Healthy records are emitted only to supersede an older red record.
          if (prevRec && prevRec.consecutiveFailures > 0) boardRecordsOut[source.id] = nextRecord(prevRec, { ok: true }, new Date().toISOString(), selfHealCfg);
        } catch (fetchErr) {
          const rec = nextRecord(boardHistory[source.id], { ok: false, error: fetchErr, probe: boardProbe }, new Date().toISOString(), selfHealCfg);
          boardRecordsOut[source.id] = rec;
          if (rec.consecutiveFailures >= selfHealCfg.quarantineAfter) console.warn(`   🔴 [Self-Heal] ${source.name} QUARANTINED after ${rec.consecutiveFailures} consecutive failed runs; it stays red and is re-probed every ${selfHealCfg.probeEveryHours}h.`);
          throw fetchErr;
        }
      }
      // The board has answered. Everything after this line is this source's write side.
      sourceFetchMs = Date.now() - sourceStartMs;
      if (capture) {
        const results = await writeCapturedSnapshots(supabase!, buildSourceId(source.type, source.target), capture, snapshotCfg, snapshotTotals);
        const problem = results.find((r) => r.status === 'failed' || (r.status === 'skipped' && r.reason === 'table_missing'));
        console.log(
          `   [Raw Snapshots] ${results.length} captured: ${results.map((r) => (r.status === 'skipped' || r.status === 'failed' ? `${r.status}:${r.reason}` : r.status)).join(', ') || 'none'}` +
            (capture.dropped ? ` (+${capture.dropped} over per-source cap)` : '') +
            (problem && 'detail' in problem && problem.detail ? ` | ${problem.detail}` : '')
        );
      }
      stats.fetched = rawJobs.length;
      summary.totalFetched += rawJobs.length;

      // Filter and deduplicate within current run
      const validJobs: NormalizedJob[] = [];
      // Whether THIS board's listing was cut short by a run-level ceiling. The completeness guard reads this instead
      // of the run's own progress: a run that has spent its cap says nothing about whether this board answered in full.
      let listingCut = false;
      for (const job of rawJobs) {
        if (!isValidJob(job, `${source.type}:${source.target}`)) {
          stats.skipped++;
          continue;
        }

        // Intra-run dedupe (ATS vs feed included) needs matching identity; listing text alone never drops a job.
        if (seenRequisitions.isDuplicate(job)) {
          stats.skipped++;
          continue;
        }

        const dedupeHash = job.dedupe_hash || computeDedupeHash(job.company, job.title, job.country_code || job.country, job.location);
        job.dedupe_hash = dedupeHash;
        job.role_category = job.role_category || detectRoleCategory(job.title, job.category, job.skills);
        job.top_keywords = job.top_keywords && job.top_keywords.length > 0
          ? job.top_keywords.slice(0, 8)
          : extractTopKeywords(job.title, job.description, job.skills, 8);
        job.is_remote = Boolean(job.is_remote ?? job.remote);
        job.source_priority = getSourcePriority(job.source_type, job.source || source.type);

        seenRequisitions.add(job);
        validJobs.push(job);
        totalAccumulatedJobs++;
        if (MAX_PER_SOURCE && validJobs.length >= MAX_PER_SOURCE) {
          listingCut = true;
          break;
        }
        if (totalAccumulatedJobs >= runJobCap) {
          listingCut = true;
          break;
        }
      }

      // Cross-run dedupe (Backend rank 98): drop feed jobs whose role is already active in the DB
      // from a verified ATS source. Live runs only; fails open (keeps everything) on any DB error.
      if (supabase && !isDryRun && !isAtsSource(source.type) && validJobs.length > 0) {
        const covered = await dropFeedJobsAlreadyCoveredByAts(supabase, validJobs);
        if (covered.dropped > 0) {
          validJobs.splice(0, validJobs.length, ...covered.kept);
          stats.skipped += covered.dropped;
          totalAccumulatedJobs -= covered.dropped;
          console.log(`   Cross-source dedupe: dropped ${covered.dropped} feed job(s) already covered by a verified ATS row.`);
        }
      }

      // AI category enrichment: only the rows the rules left empty (no category, or the neutral 'other').
      // The step is exported and driven by scripts/test-ingest-ai-enrichment-wiring.ts, because this call is
      // the only thing standing between a model answer and a real job row.
      const enriched = await applyAiCategoryEnrichment(validJobs, getAiEnrichmentRunner());
      if (enriched.applied > 0) {
        console.log(`   [AI Enrichment] ${enriched.applied} of ${validJobs.length} row(s) took a model category`);
      }

      stats.normalized = validJobs.length;
      console.log(`   Fetched: ${stats.fetched} | Valid: ${stats.normalized} | Skipped: ${stats.skipped}`);

      // Row 78: persist this run's fetch evidence (best-effort; never blocks ingestion). Built ONCE (26 Dec 2026): the
      // disappearance check below carries this object's completeness, so the guard and the stored row share a verdict,
      // and a board whose evidence write failed or timed out still has its verdict in hand.
      // A build that throws leaves no verdict, and no verdict closes nothing: evidence stays best-effort for the run.
      let runEvidence: FetchEvidence | null = null;
      try {
        runEvidence = buildSourceRunEvidence({
          source: source.type, board: source.target, startedAt: sourceStartedAt,
          finishedAt: new Date().toISOString(),
          // mapped = what the adapter itself returned from its response (ingest-level dedupe/validation is not a fetch gap).
          // fetched = what the response LISTED, from the adapter's own page report. Passing rawJobs.length in both slots made
          // "every job mapped" true by construction, so an adapter that dropped a listed posting for a missing title or
          // link still recorded a complete read (23 Dec, Ashby). With the two numbers separate, that drop is a gap.
          outcome: {
            ok: true,
            fetched: fetchCtx.report?.pages?.length
              ? fetchCtx.report.pages.reduce((n, p) => n + (p.jobsReturned || 0), 0)
              : rawJobs.length,
            mapped: rawJobs.length,
          },
          report: fetchCtx.report,
          capped: Boolean(MAX_PER_SOURCE),
        });
      } catch (e) {
        recordDegradation('fetch evidence', e);
      }
      if (supabase && !isDryRun && runEvidence) {
        await recordSourceEvidence(supabase, runEvidence);
      }
      if (supabase && !isDryRun) {
        await recordCursorVisit(supabase, source, fetchCtx, sourceStartedAt);
      }
      // Carried onto the source row so the JSON report has it too (main, 25 Dec 2026): the adapter's page log and its
      // reported total reached fetch_evidence and stopped there, which left the report unable to say why a board
      // shrank.
      stats.pages = fetchCtx?.report?.pages ?? [];
      stats.reportedTotal = fetchCtx?.report?.reportedTotal ?? null;
      // The positive half of board coverage (28 Dec 2026): the verdict the evidence row already records, carried onto
      // the source stats so the run row can list the boards this run read WHOLE. Taken from the same object the
      // evidence writer persists, so the row and the list cannot disagree about whether a board was complete.
      if (runEvidence) {
        stats.readComplete = runEvidence.completeness.complete;
        stats.readReason = runEvidence.completeness.reason;
      }

      if (validJobs.length > 0) {
        if (isDryRun || !supabase) {
          // Print sample job preview in dry run
          stats.inserted = validJobs.length;
          const s = validJobs[0];
          console.log(`   [DRY RUN] Sample Job:`);
          console.log(`     Title: ${s.title}`);
          console.log(`     Company: ${s.company} | Country: ${s.country_code || 'N/A'}`);
          console.log(`     Type: ${s.job_type} | Seniority: ${s.seniority || 'unknown'} | Remote: ${s.remote}`);
          console.log(`     Verified: ${s.verified ? 'YES (Source: ATS)' : 'NO'}`);
          console.log(`     Apply URL: ${s.apply_url}`);
          if (s.salary_text) console.log(`     Salary: ${s.salary_text}`);
        } else {
          // Resolve company_id if companies table exists.
          //
          // The question here is "is this one employer's own board or careers page", not "is this an ATS tenant". A
          // careers page's name is the employer's name, so its company row is a company row; a feed's `company` is a
          // per-job name harvested from the feed, so feeds are excluded (see EMPLOYER_CAREERS_PAGE_SOURCE_TYPES).
          // Before 1 Jan 2027 this read isAtsSource, which left every generic-scraper board's rows with a null
          // company_id by construction while the crawl touched them: wpjobs had 1,911 such rows, 1,631 of them seen
          // in the last two days.
          let companyId: string | null = null;
          // Two questions, two variables: `isAts` below still decides board health, the board-seen path and the
          // expiry arm for this board, and none of that changes here. Only the company resolve asks the wider one.
          const isAts = isAtsSource(source.type);
          const isEmployerBoard = isEmployerBoardSourceType(source.type);
          if (isEmployerBoard && hasCompaniesTable) {
            const companyName = stripBoardTypeSuffix(source.name);
            // source_url is declared `string | null`, so the fallback can be null and `||` propagates it;
            // the primary apply_url is non-nullable. getOrCreateCompany takes `string | undefined`, and a null
            // here has never meant anything different from "no sample url", so normalise it once at the point
            // the null is produced rather than widening the parameter's type.
            const sampleApplyUrl = validJobs[0]?.apply_url || validJobs[0]?.source_url || undefined;
            // Name-derived only for boards whose target cannot be a slug. Two employers whose
            // names are variants of each other ("Rivet" / "Rivet Industries") stay two rows, which
            // is the status quo on main: deduping them is a data migration, not a code path.
            const companySlug = boardCompanySlug(source.target, companyName);
            companyId = await getOrCreateCompany(supabase, companyName, companySlug, source.type, sampleApplyUrl, {
              // The raw target is the key discovery stored the company under, so resolve that first
              // even when the insert slug has to come from the name.
              boardTarget: source.target,
              slugIndex: companyState.slugIndex,
            });
          }

          // Live Supabase Sync in batches of 50
          const batchSize = 50;
          // Unchanged ids held for this board's bookkeeping flush (board-seen). Empty unless the flag is on.
          const boardSeenCollectedIds: string[] = [];
          for (let i = 0; i < validJobs.length; i += batchSize) {
            const batchChunk = validJobs.slice(i, i + batchSize);
            // One instant for both liveness stamps of this batch: a row is live from the fetch that listed it,
            // so last_seen_at and expires_at are derived from the same moment and can never disagree.
            const seenAt = new Date().toISOString();

            // Construct payload conforming to available columns
            const jobsPayload = batchChunk.map((j) => {
              const row: any = {
                source: j.source,
                source_job_id: j.source_job_id,
                ...(hasSourceIdColumn ? { source_id: buildSourceId(source.type, source.target) } : {}),
                title: j.title,
                company: j.company,
                location: j.location,
                remote: j.remote,
                remote_scope: j.remote_scope || (j.remote ? 'remote' : 'onsite'),
                job_type: j.job_type,
                apply_url: j.apply_url,
                source_url: j.source_url || j.apply_url,
                salary_text: j.salary_text,
                // Inverted source ranges are swapped here so the min <= max CHECK (04b) never rejects a write.
                salary_min: orderSalaryRange({ min: j.salary_min, max: j.salary_max }).min,
                salary_max: orderSalaryRange({ min: j.salary_min, max: j.salary_max }).max,
                currency: resolveCurrency(j),
                category: titleWinsCategory(j.title, j.category, source.category) || detectCategory(j.title),
                // Provenance: the adapters compute it and this writer used to drop it, which left
                // jobs.category_source and category_model_version null on all 697,540 active rows - so "where did
                // this category come from" could only be answered by re-reading the rules and fetching the board.
                ...(hasCategoryProvenanceColumns
                  ? {
                      category_source: j.category_source || (source.category ? 'source' : 'rules'),
                      category_model_version: j.category_model_version || CATEGORY_MODEL_VERSION,
                    }
                  : {}),
                posted_at: normalizeDate(j.posted_at),
                // Skills at write time: the adapter's own list, else a deterministic match of this row's
                // title and description against SKILLS_TAXONOMY (src/lib/ingest/rowSkills.ts). The text is
                // the same in-memory string that is offloaded to job_descriptions below, so no table read.
                skills: rowSkillsForIngest(j),
                // The score's own inputs, derived from the same in-memory row and written as ONE value: the skills a
                // posting evidences and the years it states. They are derived together because shipping one without the
                // other moved the score on 3.4-17.4% of 900 sampled rows (16 Dec), upward for seniors and downward for
                // graduates. The column is jsonb so a half-write is not representable.
                ...(hasScoringInputsColumn
                  ? scoringInputsForIngestRow(
                        { title: j.title, description: j.descriptionFull ?? j.description, skills: rowSkillsForIngest(j), category: j.category },
                        titleWinsCategory(j.title, j.category, source.category) || detectCategory(j.title)
                      )
                  : {}),
                // Row 38: persist the timezone assumption beside the instant (probe-gated, 20261206i).
                ...(hasDateProvenanceColumn ? { posted_at_tz_provenance: normalizeDateWithProvenance(j.posted_at).tzProvenance } : {}),
                last_seen_at: seenAt,
                // A job a fetch lists is live for JOB_EXPIRY_DAYS from that fetch. Written on insert and moved
                // forward by every later write (updateExistingJobs, touchUnchangedLastSeen), so the date only
                // stands still once the source stops listing the posting.
                expires_at: expiresAtForFetch(seenAt),
                is_active: true,
                status: 'active',
              };

              // If job_descriptions table exists, offload description; otherwise retain for backward compatibility
              if (!hasJobDescriptionsTable) {
                row.description = j.description || `${j.title} at ${j.company}`;
              }

              // Include new Phase 1 columns if available in database
              if (hasVerifiedColumn) {
                row.verified = j.verified ?? false;
                row.verified_at = j.verified_at || null;
                row.source_type = j.source_type || 'ats';
                row.discovered_at = j.discovered_at || new Date().toISOString();
                row.country_code = j.country_code || null;
                // Fill the legacy country text from the code, but keep 'Remote' style rows untouched
                if (j.country_code && COUNTRY_NAMES[j.country_code] && !j.remote) {
                  row.country = COUNTRY_NAMES[j.country_code];
                }
                // Row 19: remote_eligibility and eligible_countries come from ONE decision, mirroring
                // the 20261001 section 7 backfill CASE rule for rule. The adapters' looser
                // detectRemoteEligibility value (derived only from location+remote) is superseded.
                const remoteDecision = remoteEligibilityDecision(j);
                row.remote_eligibility = remoteDecision.remote_eligibility;
                if (hasEligibleCountriesColumn) row.eligible_countries = remoteDecision.eligible_countries;
                if (hasRemoteTimezoneColumn) {
                  try { Object.assign(row, remoteTimezoneIngestColumns(j as never)); } catch (tzErr) { recordDegradation('timezone constraints', tzErr); }
                }
                // 'unknown' is the absence of a level, not a level: written as NULL so counts cannot read it as data.
                row.seniority = seniorityForWrite(j.seniority);
                row.salary_period = j.salary_period || null;
                if (companyId) row.company_id = companyId;
              }

              // Include Phase 3 high-volume columns when available in database
              if (hasHighVolumeJobColumns) {
                row.role_category = j.role_category || detectRoleCategory(j.title, j.category, j.skills);
                row.top_keywords = Array.isArray(j.top_keywords) && j.top_keywords.length > 0
                  ? j.top_keywords.slice(0, 8)
                  : extractTopKeywords(j.title, j.description, j.skills, 8);
                row.dedupe_hash = j.dedupe_hash || computeDedupeHash(j.company, j.title, j.country_code || j.country, j.location);
                row.is_remote = Boolean(j.is_remote ?? j.remote);
                row.source_priority = j.source_priority || getSourcePriority(j.source_type, j.source);
              }

              if (hasNormalizationColumns) Object.assign(row, ingestNormalizationColumns(j));
              if (hasEduLangColumns) {
                // An extraction failure must never fail a job write.
                try {
                  Object.assign(row, educationLanguageIngestColumns(j));
                } catch (eduErr) {
                  recordDegradation('education/language', eduErr);
                }
              }
              if (hasEmployerIdentityColumn) {
                // An identity-evidence failure must never fail a job write.
                try {
                  Object.assign(row, employerIdentityIngestColumns(j));
                } catch (empErr) {
                  recordDegradation('employer identity', empErr);
                }
              }
              if (hasSeniorityExperienceColumns) {
                // An extraction failure must never fail a job write.
                try {
                  Object.assign(row, seniorityExperienceIngestColumns(j));
                } catch (senErr) {
                  recordDegradation('seniority/experience', senErr);
                }
              }
              if (hasSupplementalColumns) Object.assign(row, supplementalIngestColumns(j as never, process.env[SUPPLEMENTAL_FLAG]));
              if (hasOccupationColumns) Object.assign(row, occupationIngestColumns(j, process.env[OCCUPATION_FLAG]));
              if (hasApplicantCountColumns) Object.assign(row, applicantCountIngestColumns(j as never, String((row as any).source ?? 'unknown')));
              if (hasWorkAuthColumn) Object.assign(row, workAuthorizationIngestColumns(j, process.env[WORK_AUTH_REQUIREMENTS_FLAG]));
              if (hasJobCityColumns) Object.assign(row, deriveJobCity({ ...j, description: j.descriptionFull ?? j.description }));

              return row;
            });

            if (hasSourceIdColumn) assertCanonicalSourceIds(jobsPayload);

            // One unknown job type must not turn an otherwise eligible legacy batch into row updates.
            const legacy = await upsertLegacyTypedJobs(supabase, jobsPayload, { hasSourceIdColumn, hasVerifiedColumn });
            if (legacy.written > 0) {
              stats.inserted += legacy.written;

              // If job_descriptions table exists, insert/upsert descriptions
              if (hasJobDescriptionsTable && legacy.rows.length > 0) {
                const descPayload = legacy.rows
                  .map((r) => {
                    const original = batchChunk.find((b) => b.source_job_id === r.source_job_id);
                    if (!original?.description) return null;
                    return {
                      job_id: r.id,
                      description_text: original.description,
                      ...descriptionCharsField(original.description),
                      updated_at: new Date().toISOString(),
                      ...descriptionSectionsFields(original.description, original.source, original.source_job_id, original.descriptionFull),
                    };
                  })
                  .filter((item): item is ({ job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown>) => item !== null);

                if (descPayload.length > 0) {
                  await supabase.from('job_descriptions').upsert(descPayload, { onConflict: 'job_id' });
                }
              }
            }

            // Keep each lookup row aligned to its original for description fills and update retries.
            const identityPayload = legacy.remainingIndexes?.map(i => jobsPayload[i]) ?? jobsPayload;
            const identityChunk = legacy.remainingIndexes?.map(i => batchChunk[i]) ?? batchChunk;
            if (identityPayload.length > 0) {
              // Identity-scoped lookup: canonical (source_id, source_job_id), or (source, source_job_id) on the
              // legacy schema. Never by apply URL, so it cannot pick a row that belongs to another identity.
              // The compared columns ride along with the identity lookup, so the change decision costs
              // no extra read: one select per 100 ids, same as before, just wider rows.
              const compareColumns = comparableJobColumns(identityPayload.flatMap((item) => Object.keys(item)));
              // The posting-date clamp reads the stored date and the row's first-seen moment; both ride
              // along with this same lookup (a wider select on the same query), so the clamp adds no read
              // of its own. See scripts/utils/postingDate.ts for why the date never moves forward.
              const lookupColumns = Array.from(new Set([
                ...compareColumns,
                ...POSTING_DATE_LOOKUP_COLUMNS,
                // Only where the column exists: a missing one would drop the whole lookup to identity only.
                ...(hasExpiryStampColumns ? DEAD_LINK_LOOKUP_COLUMNS : []),
              ]));
              const existing = await findExistingJobs(supabase, identityPayload, {
                canonical: hasSourceIdColumn,
                compareColumns: lookupColumns,
              });
              if (markLookupMs === null) markLookupMs = Date.now() - sourceStartMs;

              const { toInsert, toUpdate, unchanged, heldDeadLinks } = planExistingWrites(identityPayload, identityChunk, existing, compareColumns);
              if (heldDeadLinks.length > 0) {
                console.log(`   [Dead Link] ${source.name}: ${heldDeadLinks.length} listed job(s) left closed, their page is confirmed gone.`);
                const heldError = await touchHeldDeadLinks(supabase, heldDeadLinks, sourceFetchedAt);
                if (heldError) console.warn(`   \u26a0\ufe0f [Dead Link] ${source.name}: last_seen_at stamp failed: ${heldError}`);
              }
              // What was actually changing, per source. This is the measurement: without it "updated"
              // cannot be told apart from "rewritten because nothing compared the row".
              for (const row of toUpdate) {
                for (const col of row.changedColumns || []) {
                  stats.changedColumns = stats.changedColumns || {};
                  stats.changedColumns[col] = (stats.changedColumns[col] || 0) + 1;
                }
              }
              if (unchanged.length > 0) {
                stats.unchanged = (stats.unchanged || 0) + unchanged.length;
                const stampPlan = unchangedStampPlan(process.env[INGEST_BOARD_SEEN_FLAG], {
                  isAts,
                  sourceId: hasSourceIdColumn ? buildSourceId(source.type, source.target) : null,
                  hasBoardSeenTable,
                });
                if (stampPlan === 'collect') {
                  // Held, not stamped: one row for the board replaces these stamps, but only if the whole board was
                  // read. The bookkeeping flush decides that, and stamps these ids the old way when it cannot.
                  boardSeenCollectedIds.push(...unchanged.map((row) => row.id));
                } else {
                  const touchError = await touchUnchangedLastSeen(
                    supabase,
                    unchanged.map((row) => row.id),
                    stats,
                    UPDATE_RETRY_DELAY_MS,
                    UNCHANGED_TOUCH_CHUNK,
                    source.name,
                    sourceFetchedAt
                  );
                  markTouchMs = Date.now() - sourceStartMs;
                  if (touchError) {
                    console.warn(`   \u26a0\ufe0f [Heartbeat Error] ${source.name}: last_seen_at touch failed: ${touchError}`);
                  }
                }
              }
                // A row whose ONLY new content is a posting body is still classified unchanged: the body
                // lives in job_descriptions and never appears in the jobs payload, so the change detector
                // cannot see it. Without this, a source whose adapter starts returning a body (workable's
                // details=true, breezy's verbose=true) fills nothing for rows that are otherwise identical -
                // which is most of them, and exactly the 75k rows those two fixes exist for.
                // ignoreDuplicates makes this fill-only: an existing body is never replaced.
                if (hasJobDescriptionsTable) {
                  const descFill = unchanged
                    .map((row) => {
                      const desc = row.original?.description;
                      if (!desc) return null;
                      return {
                        job_id: row.id,
                        description_text: desc,
                        updated_at: new Date().toISOString(),
                        ...descriptionSectionsFields(desc, row.original.source, row.original.source_job_id, row.original.descriptionFull),
                      };
                    })
                    .filter((x): x is { job_id: string; description_text: string; description_chars: number; updated_at: string } & Record<string, unknown> => x !== null);
                  if (descFill.length > 0) {
                    const fillWrite = await jobsWrite(
                      () => supabase
                        .from('job_descriptions')
                        .upsert(descFill, { onConflict: 'job_id', ignoreDuplicates: true }),
                      { rows: descFill.length }
                    );
                    if (fillWrite.status === 'deferred') countDeferred(stats, descFill.length);
                    else if (fillWrite.value?.error) console.warn(`   [Description Fill] ${source.name}: ${fillWrite.value.error.message}`);
                  }
                }

              // 1. Batch Insert ALL new items at once (retried once on a statement timeout, then row by row)
              if (toInsert.length > 0) {
                await insertNewJobs(supabase, toInsert, stats, { hasJobDescriptionsTable, batchChunk: identityChunk, sourceName: source.name });
              }

              // 2. Parallel Update for existing items (retried once; real failures are counted and logged)
              if (toUpdate.length > 0) {
                const firstUpdateError = await updateExistingJobs(
                  supabase,
                  toUpdate,
                  stats,
                  hasJobDescriptionsTable,
                  UPDATE_RETRY_DELAY_MS,
                  // 25 with the bulk path, 5 without: the chunk is the bulk call's batch size, and leaving it at 5 when
                  // the flag is off keeps this run's requests exactly what they were (five rows in flight, not 25).
                  ingestFlagOn(process.env[INGEST_BULK_UPDATES_FLAG]) && hasBulkUpdateFunction ? BULK_UPDATE_CHUNK : 5,
                  sourceFetchedAt,
                  false,
                  source.type
                );
                if (firstUpdateError) {
                  console.warn(`   ⚠️ [Write Error] ${source.name}: job update failed after retry: ${firstUpdateError}`);
                }
              }
            }

            // Row 20: one job_locations row per source-stated location. Runs after this chunk's job writes; each job's id is
            // resolved by identity. A failure here is logged and never fails the job write.
            if (hasJobLocationsTable && supabase && !isDryRun) {
              try {
                const ids = await findExistingJobs(supabase, jobsPayload, { canonical: hasSourceIdColumn });
                const items = jobsPayload.flatMap((_p, k) => (ids[k] ? [{ jobId: ids[k]!.id, job: batchChunk[k] as never }] : []));
                const lr = await writeJobLocations(supabase, items);
                if (lr.error) recordDegradation('job locations', lr.error);
              } catch (jlWriteErr) {
                recordDegradation('job locations', jlWriteErr);
              }
            }
          }
          console.log(`   ✅ Synced ${stats.inserted + stats.updated} jobs (${stats.inserted} new, ${stats.updated} updated, ${stats.unchanged || 0} unchanged - heartbeat only).`);
          const detailFetchedIds = stats.detailFetchedIds ?? [];
          if (detailFetchedIds.length > 0) {
            // A body that cost a request and did not land is refetched on the next visit. It is its own number
            // because "fetched" hides it: the request was paid, the row is not there, and nothing else in the run
            // log would ever mention it.
            const bodies = countDetailBodies(detailFetchedIds, stats.writtenSourceJobIds ?? new Set<string>());
            console.log(
              `   ⏱ [Detail Persist] ${source.name}: ${bodies.fetched} body request(s), ${bodies.landed} landed, ${bodies.dropped} dropped (refetched next visit).`
            );
          }

          // Row 335: how the request for each posting's own page ended. A failed request used to leave the same trace as a
          // posting with no text, which is none.
          const descriptionResults = fetchCtx?.descriptionResults;
          if (descriptionResults?.size) {
            const results = countDescriptionResults(descriptionResults);
            console.log(`   📄 [Description Requests] ${source.name}: ${results.ok} with text, ${results.empty} with none, ${results.failed} failed.`);
            if (hasDescriptionFetchResult && hasSourceIdColumn && supabase && !isDryRun) {
              try {
                const resultErr = await writeDescriptionFetchResults(supabase, buildSourceId(source.type, source.target), descriptionResults);
                if (resultErr) recordDegradation('description fetch result', resultErr);
              } catch (resultWriteErr) {
                recordDegradation('description fetch result', resultWriteErr);
              }
            }
          }

          // Board success tracking & Job Disappearance Detection for ATS boards are queued here and
          // written in batches by flushIngestBookkeeping. The decisions are unchanged; only the
          // writes moved out of the per-source path.
          const degradedRead = (fetchCtx as { degradedRead?: string } | undefined)?.degradedRead;
          if (degradedRead) recordDegradedRead(source.type, degradedRead);
          if (isAts && supabase && !isDryRun) {
            healthQueue.push({ atsType: source.type, target: source.target, companyId, jobCount: validJobs.length });
            const disappearanceCheck: DisappearanceCheck = {
              sourceId: hasSourceIdColumn ? buildSourceId(source.type, source.target) : null,
              atsType: source.type,
              target: source.target,
              companyName: stripBoardTypeSuffix(source.name),
              companyId,
              returned: new Set(validJobs.map((j) => j.source_job_id).filter(Boolean) as string[]),
              // A partial listing is an incomplete one for this decision: the board answered with less than its
              // listing, so a stored row missing from it is not evidence that the posting was removed.
              skipReason: disappearanceSkipReason(
                validJobs.length,
                listingCut || listingIsPartial(fetchCtx),
                stats.failed
              ),
              closeVerdict: runEvidence?.completeness ?? null,
              partialBodies: (fetchCtx as { partialBodies?: boolean } | undefined)?.partialBodies === true,
            };
            detectQueue.push(disappearanceCheck);
            // Board-seen: the flush makes this board's decision once the whole board has been read. Queued for every
            // ATS board when the flag is on, including one with no unchanged rows - the row also tells cleanup the
            // board is live and starts the close trigger's 14 days, and neither depends on there being stamps to skip.
            if (unchangedStampPlan(process.env[INGEST_BOARD_SEEN_FLAG], {
              isAts: true,
              sourceId: disappearanceCheck.sourceId,
              hasBoardSeenTable,
            }) === 'collect') {
              boardSeenQueue.push({
                check: disappearanceCheck,
                ids: boardSeenCollectedIds.slice(),
                stats,
                sourceName: source.name,
                fetchInstant: sourceFetchedAt,
              });
            }
          }

          // Board-seen for every other board type (25 Dec 2026). Until now the whole block above sat inside `isAts`,
          // so a feed or aggregator board could never write a shield row, and its jobs expired on the 7-day clock
          // while the board was still being read successfully. The shield is 'shield' mode: one row, no expiry. The
          // expiry decision stays inside `isAts` above, because expiring a feed board's jobs is not the same act as
          // recording that it was read.
          if (!isAts && supabase && !isDryRun && hasSourceIdColumn && hasBoardSeenTable && ingestFlagOn(process.env[INGEST_BOARD_SEEN_FLAG])) {
            const feedSourceId = buildSourceId(source.type, source.target);
            const feedSkip = disappearanceSkipReason(
              validJobs.length,
              listingCut || listingIsPartial(fetchCtx),
              stats.failed
            );
            if (feedSourceId && boardSeenQualifies(feedSkip)) {
              boardSeenQueue.push({
                check: {
                  sourceId: feedSourceId,
                  atsType: source.type,
                  target: source.target,
                  companyName: stripBoardTypeSuffix(source.name),
                  companyId,
                  returned: new Set(validJobs.map((j) => j.source_job_id).filter(Boolean) as string[]),
                  skipReason: feedSkip,
                },
                ids: [],
                stats,
                sourceName: source.name,
                fetchInstant: sourceFetchedAt,
                mode: 'shield',
              });
            }
          }
        }
      }
    } catch (err: any) {
      // A fetch that threw spent this source's whole time failing, so it is reported as fetch time rather than as a
      // missing number: "fetch_ms=4100, write_ms=0" says the board never answered, which is the useful reading.
      if (sourceFetchMs === null) sourceFetchMs = Date.now() - sourceStartMs;
      // A challenge is a block, not a failure: the board stays in rotation and is reported as blocked.
      if (recordSourceOutcome(stats, err) === 'blocked') {
        console.warn(`   [Source Blocked] ${source.name} (${source.type}): the site answered a bot challenge, not a failure. The board stays in rotation and is not counted against. ${err.message}`);
      }
      // Row 78: a failed run is evidence too (page_error), and shields jobs from expiry.
      // 28 Dec 2026: the class and the HTTP status travel with the failure. A null status on a page_error used to be
      // indistinguishable from every other failure, which is why one lever board failed identically for a week before
      // anyone could name the cause.
      if (supabase && !isDryRun) {
        await recordSourceEvidence(supabase, {
          source: source.type, board: source.target, startedAt: sourceStartedAt,
          finishedAt: new Date().toISOString(),
          outcome: { ok: false, ...classifyFetchError(err) },
        });
      }
      console.warn(`   ⚠️ [Source Warning] Failed/timed out processing ${source.name}: ${err.message}`);


      // Track consecutive board failures
      // A blocked board is not a failing board: it must not creep toward the disable-after-three-failures rule.
      if (shouldCountBoardFailure(stats) && isAtsSource(source.type) && supabase && !isDryRun) {
        try {
          const { data: boardRow } = await supabase
            .from('company_boards')
            .select('id, failure_count')
            .eq('ats_type', source.type)
            .eq('slug', source.target)
            .maybeSingle();

          const currentFailures = (boardRow?.failure_count || 0) + 1;
          const shouldDisable = currentFailures >= 3;

          await supabase
            .from('company_boards')
            .update({
              failure_count: currentFailures,
              enabled: !shouldDisable,
            })
            .eq('ats_type', source.type)
            .eq('slug', source.target);

          if (shouldDisable) {
            console.warn(`   ⚠️ Board [${source.type}] ${source.target} disabled after 3 consecutive failures. Active jobs preserved.`);
            // DESTRUCTIVE SAFETY: Do NOT mass-expire jobs on fetch failures!
            // A source fetch returning empty or error must NEVER be treated as proof that jobs disappeared.
          }
        } catch {}
      }
    } finally {
      const written = stats.inserted + stats.updated;
      const warnings = stats.warnings || 0;
      // Per source, not per worker slot: both spans are read inside this source's own block, so a pooled run cannot
      // attribute one board's work to another. The split is what makes the tail greppable - sort by fetch_ms and the
      // boards that eat the budget are the top of the list.
      const sourceTotalMs = Date.now() - sourceStartMs;
      const fetchMs = sourceFetchMs ?? sourceTotalMs;
      console.log(
        `   📋 [Source Summary] ${source.name} (${source.type}): fetched=${stats.fetched}, written=${written}, unchanged=${stats.unchanged || 0}, skipped=${stats.skipped}, duplicate_skipped=${stats.duplicateSkipped || 0}, warnings=${warnings}, fetch_ms=${fetchMs}, write_ms=${Math.max(0, sourceTotalMs - fetchMs)}, detail_refreshed=${stats.detailRefreshed || 0}, t_lookup_ms=${formatPhaseMark(markLookupMs)}, t_touch_ms=${formatPhaseMark(markTouchMs)}, gate_stmts=${gateScope.statements}, gate_wait_ms=${gateScope.waitMs}`
      );
      if (stats.changedColumns && Object.keys(stats.changedColumns).length > 0) {
        const top = Object.entries(stats.changedColumns)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 5)
          .map(([col, n]) => `${col}=${n}`)
          .join(', ');
        console.log(`   [Change Detail] ${source.name}: ${top}`);
      }
    }

    await maybeFlushBookkeeping();
    summary.sources.push(stats);
    summary.totalInserted += stats.inserted;
    summary.totalUpdated += stats.updated;
    summary.totalUnchanged = (summary.totalUnchanged || 0) + (stats.unchanged || 0);
    summary.totalSkipped += stats.skipped;
    summary.totalFailed += stats.failed;
    // Per-source write-error budget: tolerate a failed row, fail the shard only when the budget is crossed.
    const verdict = evaluateWriteErrorBudget(stats);
    const { rowsInSource, budget: sourceBudget, failedStatements } = verdict;
    if (verdict.exceeded) {
      summary.writeErrorBudgetExceeded = true;
      console.warn(
        `   ⚠️ [Write Error Budget] ${source.name}: ${failedStatements} failed write statement(s) (${stats.failed} row(s)) exceeds the budget of ${sourceBudget} for ${rowsInSource} rows; the shard will exit non-zero and expiry stays vetoed.`
      );
    } else if (stats.failed > 0) {
      summary.toleratedWriteErrors = (summary.toleratedWriteErrors || 0) + stats.failed;
      console.warn(
        `   ⚠️ [Write Error Tolerated] ${source.name}: ${failedStatements} failed write statement(s) (${stats.failed} row(s)) inside the budget of ${sourceBudget} for ${rowsInSource} rows; the source kept ingesting.`
      );
    }
    // The four numbers that make contention readable beside data failures (21 Dec). A shard that failed on
    // contention and one that failed on bad rows must not look the same in the log.
    if ((stats.contended || 0) > 0) {
      console.log(
        `   🔁 [Write Contention] ${source.name}: attempted ${rowsInSource}, written ${stats.inserted + stats.updated}, ` +
          `contended ${stats.contended}, failed ${stats.failed}.`
      );
    }
    summary.totalWarnings = (summary.totalWarnings || 0) + (stats.warnings || 0);
    summary.totalBlocked = (summary.totalBlocked || 0) + (stats.blocked || 0);
    summary.totalDuplicateSkipped = (summary.totalDuplicateSkipped || 0) + (stats.duplicateSkipped || 0);
    summary.totalDeferredForGate = (summary.totalDeferredForGate || 0) + (stats.deferredForGate || 0);
    summary.totalDescriptionsLost = (summary.totalDescriptionsLost || 0) + (stats.descriptionsLost || 0);
    summary.totalInsertedWithNoText = (summary.totalInsertedWithNoText || 0) + (stats.insertedWithNoText || 0);
  }

  // Cross-lane board claims (24 Dec 2026). The Python lane and this one fetch overlapping boards with different
  // normalisations and neither knew what the other was doing: on 24 Dec the Python run rewrote all 350 rows of two
  // boards minutes after this lane had written them. Claim the boards this shard is about to fetch and skip the ones a
  // live run of either lane already holds. Off unless the flag is on, and fail-open, so a missing function or a
  // failed call leaves the run exactly as it was.
  let claimRunId: string | null = null;
  let claimedIds: string[] = [];
  if (sourceClaimsEnabled() && supabase) {
    claimRunId = runRowId ? `ts-${runRowId}` : `ts-${process.env.GITHUB_RUN_ID ?? 'local'}-${Date.now()}`;
    const requested = sources.map((src) => buildSourceId(src.type, src.target));
    const claim = await claimSources(supabase, requested, claimRunId);
    claimedIds = Array.from(claim.claimed);
    if (claim.degraded) {
      // Two surfaces, because a degraded claim looks exactly like a healthy run from the outside: a durable row the
      // health read counts by job_type, and a note on this run's own row so the run cannot claim to be clean.
      const recorded = await recordClaimsDegraded(supabase, {
        runId: claimRunId,
        boards: requested.length,
        reason: 'claim function unavailable or answered unusably',
        startedAt: new Date(startTime).toISOString(),
      });
      claimsDegradedNote =
        `source claims degraded: ${requested.length} board(s) fetched unclaimed` +
        (recorded ? '' : ' (degraded row not written)');
      console.log(`   \u{1F512} [Source Claims] degraded; ${recorded ? 'cron_run_logs row written' : 'cron_run_logs row NOT written'}`);
    }
    if (claim.heldByOtherLane > 0 || claim.degraded) {
      console.log(
        `   \u{1F512} [Source Claims] ${claim.claimed.size}/${requested.length} board(s) claimed, ` +
          `${claim.heldByOtherLane} held by the other lane${claim.degraded ? ' (DEGRADED: proceeding unclaimed)' : ''}`
      );
    }
    sources = sources.filter((src) => claim.claimed.has(buildSourceId(src.type, src.target)));
    if (sources.length === 0) {
      console.log('   \u{1F512} [Source Claims] every board in this shard is held by another run; nothing fetched this fire.');
    }
  }

  // Run sources with concurrency worker pool
  let nextIdx = 0;
  async function worker() {
    while (nextIdx < sources.length) {
      if (totalAccumulatedJobs >= runJobCap) {
        stoppedBy = stoppedBy ?? 'cap';
        break;
      }
      if (Date.now() >= deadlineAt) {
        stoppedBy = stoppedBy ?? 'deadline';
        break;
      }
      const currentIdx = nextIdx++;
      await processSource(sources[currentIdx], currentIdx);
      // Row 47: a run that is still working says so, so the fire guard can tell a working run from a stuck one
      // by liveness instead of by age. Throttled to one row update per interval, and never awaited into failure.
      if (runRowId && Date.now() - lastRunHeartbeatAt >= RUN_HEARTBEAT_INTERVAL_MS) {
        lastRunHeartbeatAt = Date.now();
        await heartbeatIngestRun(supabase, runRowId);
      }
    }
  }

  const poolSize = Math.max(1, Math.min(CONCURRENCY, sources.length));
  console.log(`Starting worker pool with ${poolSize} concurrent workers...`);
  const workers = Array.from({ length: poolSize }, () => worker());
  await Promise.all(workers);

  // One line for the run, not one per board: the count is the fact, and a board-by-board warning is how this stayed
  // invisible in the log for a week.
  for (const [key, boards] of degradedReads) {
    console.warn(`   \u26a0\ufe0f [Degraded Read] ${boards} board(s) read through a fallback - ${key}`);
  }

  // Release what this run held, and record the visit for the cadence rule that comes later. A run that dies before
  // this point leaves claims that expire with the run's own lifetime, which is why the TTL is the job timeout.
  if (claimRunId && claimedIds.length && supabase) {
    const released = await releaseSources(supabase, claimedIds, claimRunId);
    console.log(`   \u{1F513} [Source Claims] released ${released} board(s)`);
  }

  // The end-of-shard retry for rows a lock timeout left unwritten (21 Dec). It runs before the final flush, so a row
  // it writes is in the same bookkeeping as every other, and it reports per source what it attempted and what landed.
  await retryContendedUpdates(supabase, summary, { hasJobDescriptionsTable, fetchInstant: undefined });

  // Flush whatever the last batch left, even when the shard is about to be cut by the timeout.
  await maybeFlushBookkeeping(true);

  // Cleanup & expiration phase
  //
  // An operator-scoped run (--source, --limit, --offset, --per-source) does not run cleanup at all. It was gated on
  // the unseen rule only, and the other two rules - max posted age and expires_at - then ran corpus-wide from a run
  // that had looked at one source: on 13 Dec a single-source run expired 1,000 jobs and purged 119 that way. A run
  // that did not look at the corpus cannot judge the corpus. Sharded runs keep the behaviour they had, because a
  // shard cycle does cover every source.
  const runCleanupPhase = shouldRunCleanupPhase({
    isSkipCleanup,
    sourceFilter,
    maxSourcesLimit: MAX_SOURCES_LIMIT,
    offset: OFFSET,
    maxPerSource: MAX_PER_SOURCE,
  });
  if (runCleanupPhase && supabase) {
    // Destructive safety: unseen-based expiration needs a complete, full-corpus run whose sources did not
    // cross their write-error budgets. A tolerated failed row does not cost the run its expiry.
    const isFullRun = isFullRunForExpiry({
      isSeedRun,
      isShardedRun,
      sourceFilter,
      maxSourcesLimit: MAX_SOURCES_LIMIT,
      offset: OFFSET,
      maxPerSource: MAX_PER_SOURCE,
      summary,
    });
    const cleanupResult = await runJobCleanup(supabase, {
      dryRun: isDryRun,
      skipUnseenCheck: !isFullRun,
    });
    summary.cleanup = cleanupResult;
  }

  const endTime = Date.now();
  summary.completedAt = new Date(endTime).toISOString();
  summary.durationSeconds = Math.round((endTime - startTime) / 1000);

  // Coverage in numbers. A run that did not reach the end of its slice says so here, and the next visit to this shard
  // starts where this one stopped instead of at the top.
  const sourcesLeft = Math.max(0, sliceWorkSize - sourcesAttempted);
  // With the visit order on, the next visit does not resume at an index: it takes the never-attempted sources first and
  // then the longest wait, so recording a position here would describe a resume that will not happen.
  const nextIndex = orderedByVisitAge ? 0 : sourcesLeft > 0 ? resumeAt + resumeIndexForSlice(workIds, attemptedIds) : 0;
  // The previous visit to this shard is the only memory a block has. Read it from the run rows rather than a new
  // column: null means there is nothing to compare against, which is different from "nothing was blocked".
  let previousBlocked: BlockedMemoryEntry[] | null = null;
  if (supabase && SHARD_INDEX !== null) {
    try {
      const { data: priorRuns } = await supabase
        .from('ingest_runs')
        .select('started_at, per_source_counts')
        .order('started_at', { ascending: false })
        .limit(30);
      const prior = (priorRuns || []).find((row: any) => {
        const cov = row?.per_source_counts?.coverage;
        return cov && cov.shard_id === SHARD_INDEX && Date.parse(row.started_at) < startTime;
      });
      if (prior) {
        const list = (prior as any)?.per_source_counts?.coverage?.blocked;
        previousBlocked = Array.isArray(list) ? (list as BlockedMemoryEntry[]) : [];
      }
    } catch {
      previousBlocked = null;
    }
  }

  const shardProgress: ShardProgress = {
    shard_id: SHARD_INDEX,
    slice_size: sliceIds.length,
    next_index: nextIndex,
    order: orderedByVisitAge ? 'visit_age' : 'config',
    ...(degradedReads.size > 0 ? { degraded_reads: Object.fromEntries(degradedReads) } : {}),
    unvisited_promoted: unvisitedPromoted,
    unvisited_deferred: unvisitedDeferred,
    ...(deferredQueue.length > 0 ? { deferred_queue: deferredQueue } : {}),
    last_source_id: nextIndex > 0 ? (sliceIds[nextIndex - 1] ?? null) : null,
    sources_attempted: sourcesAttempted,
    sources_with_rows: countSourcesFetched(summary.sources),
    sources_written: countSourcesWritten(summary.sources),
    sources_left: sourcesLeft,
    jobs_fetched: summary.totalFetched,
    jobs_written: summary.totalInserted + summary.totalUpdated,
    stopped_by: sourcesLeft > 0 ? stoppedBy : null,
    complete: sourcesLeft === 0,
    // What the next visit for this shard will compare against: the boards blocked now, with their kind and the instant
    // the block was first seen, carried forward from the previous visit when the block persists.
    blocked: classifyBlocked(summary.sources.map(reportSourceRow), previousBlocked).current,
  };

  // Classify the rows that arrived without a category (26 Dec 2026). The Python scraper no longer writes the column,
  // so its rows land NULL and this is where they get a value. A row that already has a category is left alone, stamped
  // or not (1 Jan 2027). Bounded per run on purpose: a repair that sweeps the table during an ingest is how an ingest
  // wave meets a table rewrite, and this column carries seven indexes, three of them covering the feed and match paths.
  if (!isDryRun) {
    try {
      const categoryFill = await fillMissingCategories(supabase, { limit: CATEGORY_FILL_DEFAULT_LIMIT });
      if (categoryFill.scanned > 0) {
        const failedNote = categoryFill.failed > 0 ? `, ${categoryFill.failed} failed` : '';
        const unchangedNote = categoryFill.unchanged > 0 ? `, ${categoryFill.unchanged} unchanged` : '';
        console.log(`   category fill: ${categoryFill.filled}/${categoryFill.scanned} rows classified, ${categoryFill.leftNull} left null (no title)${unchangedNote}${failedNote}`);
      }
    } catch (err: any) {
      recordDegradation('category fill', err);
    }
  }

  // One composed summary for the row and for the printed line below (21 Dec): the two must not be able to tell a
  // reader different stories about why this run is what it is.
  const runSummary = runRecordSummary(summary, { schemaDetectionError, degradedFeatures });

  // The run got to its own record: the watchdog has nothing left to say. Disarmed before the write, so a run that is
  // only late is recorded by its own status and never by a timer that happened to fire while it was finishing.
  if (runWatchdog) {
    clearTimeout(runWatchdog);
    runWatchdog = null;
  }

  // The timer had already fired, so disarming changed nothing: the row currently carries the watchdog's claim that the
  // source did not return, and this write is about to give it a status that says the run finished (27 Dec). Correct
  // the note instead of leaving the row contradicting itself - the hang stays, the claim about the source becomes what
  // the source actually did.
  const watchdogSourceId = runWatchdogFire.sourceId;
  const watchdogCorrection = runWatchdogFire.firedAt
    ? runWatchdogRecordNote({
        firedAt: runWatchdogFire.firedAt,
        recordedAt: summary.completedAt || new Date().toISOString(),
        deadlineMinutes: RUN_DEADLINE_MINUTES,
        sourceId: watchdogSourceId,
        source: watchdogSourceId ? summary.sources.find((s) => s.sourceId === watchdogSourceId) ?? null : null,
      })
    : undefined;

  await recordIngestRun(supabase, summary, {
    isDryRun,
    isShardedRun,
    isScheduledRun,
    boardRecordsOut,
    selfHealOn: SELF_HEAL_ON,
    shardProgress,
    runId: runRowId,
    runSummary,
    errorNote: watchdogCorrection,
    watchdog: watchdogCoverage(),
  });

  // Hand new / ineligible-logo companies to the shared logo repair loop (fail-open until the
  // 20261122_company_logo_contract migration is applied; never fails ingestion).
  if (supabase && !isDryRun && logoRepairQueue.size > 0) {
    const q = await enqueueCompanyLogos(supabase, Array.from(logoRepairQueue));
    summary.logos = {
      companiesSeen: logoRepairQueue.size,
      enqueued: q.status === 'ok' ? q.enqueued : null,
      status: q.status === 'error' ? `error: ${q.error}` : q.status,
      affectedIds: Array.from(logoRepairQueue).slice(0, 200),
      coverage: q.status === 'ok' ? q.coverage : null,
    };
    console.log(`Logo repair summary: ${JSON.stringify(summary.logos)}`);
  }

  // Refresh planner statistics after the bulk load (Database row #73,
  // migration 20261106q). Fail-open: until the migration is applied the
  // function is missing - warn and skip without failing the run.
  // Full ANALYZE of jobs costs ~6s per call and runs once per shard (700 calls observed). Autovacuum
  // already covers small loads, so only refresh stats when this run wrote a meaningful batch of rows.
  // Updates count: they move n_mod_since_analyze exactly as inserts do, and gating on inserts alone
  // skipped the refresh for a shard that wrote 100 inserts and 4,446 updates (run 48637859403).
  // The variable keeps its old name so an existing workflow env keeps working; the value is rows.
  // INGEST_ANALYZE_MIN_INSERTS=0 restores the old always-analyze behavior.
  const analyzeMinRows = Number.parseInt(process.env.INGEST_ANALYZE_MIN_INSERTS ?? '', 10);
  const analyzeThreshold = Number.isFinite(analyzeMinRows) && analyzeMinRows >= 0 ? analyzeMinRows : 1000;
  const analyzeRows = analyzeWork(summary.totalInserted, summary.totalUpdated);
  const shouldAnalyze = shouldAnalyzeAfterIngest(summary.totalInserted, summary.totalUpdated, analyzeThreshold);
  if (supabase && !isDryRun && !shouldAnalyze) {
    console.log(`- Skipping post-ingest ANALYZE: ${analyzeRows} rows written < ${analyzeThreshold} (autovacuum covers it).`);
  }
  if (supabase && !isDryRun && shouldAnalyze) {
    try {
      const analyzeOutcome = await refreshPlannerStats(
        (fn) => supabase.rpc(fn),
        (line) => console.log(line),
        (line) => console.warn(line),
      );
      if (analyzeOutcome.path === 'split') {
        console.log(`Post-ingest ANALYZE: ${analyzeOutcome.refreshed.join(', ')} refreshed.`);
      } else if (analyzeOutcome.path === 'mixed' || analyzeOutcome.path === 'legacy') {
        console.log(`Post-ingest ANALYZE: ${analyzeOutcome.refreshed.join(', ')} refreshed through analyze_after_ingest (the split is not applied here yet).`);
      }
    } catch (analyzeEx) {
      // ALLOWLISTED: ANALYZE only refreshes planner statistics after the writes are done. Its failure
      // changes no row and no count.
      console.warn(`- Post-ingest ANALYZE failed (non-fatal): ${analyzeEx}`);
    }
  }

  // The rules-only share is part of the summary whether the pass ran or not: a shortfall in coverage must
  // never read as full coverage.
  if (aiEnrichmentRunner) summary.aiEnrichment = aiEnrichmentRunner.summary();
  // The gate's own counters, read once here: they are process-wide, so they also cover the writes whose helper had no
  // source stats to charge (the late-body scoring fill).
  summary.writeGate = {
    statements: jobsWriteGate.statements,
    deferredStatements: jobsWriteGate.deferredStatements,
    deferredRows: jobsWriteGate.deferredRows,
    maxInFlight: jobsWriteGate.maxInFlight,
  };

  // The bulk path's own count, before the table: one line, greppable, and the only positive evidence that the path
  // ran at all. It prints whether the flag is on or off, so a run with the flag off reads calls=0 rows=0 rather than
  // leaving a reader to infer that from silence.
  console.log(bulkUpdateSummaryLine());

  // Print Summary Table
  console.log(`\n======================================================`);
  console.log(`📊 INGESTION SUMMARY REPORT`);
  console.log(`======================================================`);
  console.table(
    summary.sources.map((s) => ({
      Source: s.sourceName,
      Type: s.type,
      Fetched: s.fetched,
      Written: s.inserted + s.updated,
      Unchanged: s.unchanged || 0,
      Skipped: s.skipped,
      Warnings: s.warnings || 0,
      Errors: s.failed,
      // A board the run fetched nothing from because the site turned it away. Its own column, because a run that
      // dropped 27 boards used to print exactly what a run that dropped none printed.
      Blocked: s.blocked || 0,
    }))
  );

  console.log(`Total Fetched:    ${summary.totalFetched}`);
  console.log(`Total Written:    ${summary.totalInserted + summary.totalUpdated} ${isDryRun ? '(dry-run)' : ''}`);
  console.log(`Total Unchanged:  ${summary.totalUnchanged || 0} (heartbeat only, no content write)`);
  console.log(`Total Skipped:    ${summary.totalSkipped}`);
  // Printed every run, including when the count is zero, so "is the identifier rule eating more than it did yesterday"
  // is a line to compare rather than a grep over every reject. The per-row lines above say what it ate; this says how
  // much, and from how many sources.
  const identifierRejects = drainIdentifierTitleRejects();
  const identifierSources = [...new Set(identifierRejects.map((r) => r.source))].sort();
  console.log(
    `Titles dropped as identifiers: ${identifierRejects.length}` +
      (identifierRejects.length > 0 ? ` from ${identifierSources.length} source(s): ${identifierSources.join(', ')}` : '')
  );
  console.log(`Total Warnings:   ${summary.totalWarnings || 0}`);
  console.log(`Duplicate Skipped: ${summary.totalDuplicateSkipped || 0}`);
  // Two numbers that used to be invisible (2 Jan 2027): a text the run paid a request for and could not store, and a
  // row inserted with no text because the board published none. The first is a loss and the second is the corpus's
  // shape; the run says both so neither has to be inferred from an 8% of active jobs with no body.
  console.log(`Texts Lost:       ${summary.totalDescriptionsLost || 0} (description write failed after its retry)`);
  console.log(`Inserted No Text: ${summary.totalInsertedWithNoText || 0} (the board published no body)`);
  console.log(`Total Errors:     ${summary.totalFailed}`);
  const blockedSources = summary.sources.filter((s) => (s.blocked || 0) > 0);
  // Printed from the same composed summary the row stores, not from a second count of the same rows.
  console.log(`Total Blocked:    ${runSummary.blocked} board(s) turned away by a bot challenge - fetched nothing, not counted as failures`);
  for (const s of blockedSources) {
    console.warn(`   [Blocked] ${s.sourceName} (${s.type}): ${s.error || 'blocked'}`);
  }
  if (blockedSources.length > 0) {
    console.warn(
      `   ⚠️ [Coverage] ${blockedSources.length} board(s) contributed nothing to this run: their rows age toward the expiry window while they stay blocked. This run is not a clean success.`
    );
  }
  // The gate is reported even when it deferred nothing: a run that serialised its writes and a run that did not used
  // to print the same summary, which is how the contention stayed invisible.
  console.log(`Write Gate:       ${summary.writeGate?.statements ?? 0} statement(s) ran one at a time (max in flight ${summary.writeGate?.maxInFlight ?? 0})`);
  if ((summary.writeGate?.deferredStatements ?? 0) > 0) {
    console.warn(`   \u23f3 [Write Gate] ${summary.writeGate!.deferredStatements} write statement(s) carrying ${summary.writeGate!.deferredRows} row(s) were deferred: the writer ahead held the gate past the wait bound. Those rows are left for the next visit and are not counted as errors.`);
  }
  if (!isSkipCleanup && supabase) {
    console.log(`Expired Marked:   ${summary.cleanup.markedExpired}`);
    console.log(`Purged Deleted:   ${summary.cleanup.permanentlyDeleted}`);
  }
  if (snapshotsOn) {
    console.log(`Raw Snapshots:    written=${snapshotTotals.written} duplicate=${snapshotTotals.duplicate} skipped=${snapshotTotals.skipped} failed=${snapshotTotals.failed}`);
  }
  if (summary.aiEnrichment) {
    console.log(`AI Enrichment:    ${describeAiEnrichment(summary.aiEnrichment)}`);
  }
  console.log(`Duration:         ${summary.durationSeconds}s`);
  console.log(`Coverage:         ${shardProgress.sources_attempted}/${shardProgress.slice_size} sources attempted, ${shardProgress.sources_with_rows} returned rows, ${shardProgress.sources_written} wrote rows, ${shardProgress.sources_left} left${shardProgress.stopped_by ? ` (${shardProgress.stopped_by})` : ''}, ${coverageResumeClause(shardProgress.order, shardProgress.next_index)}`);
  console.log(`======================================================\n`);

  // The same numbers in a file the workflow uploads, so they outlive the log.
  writeIngestReport(summary, shardProgress, process.cwd(), previousBlocked);

  // The same rule on the main path: cleanup runs here too, and a stage that failed means the run did not do its job.
  const cleanupFailures = (summary.cleanup as any)?.failures ?? [];
  if (cleanupFailures.length > 0) {
    for (const failure of cleanupFailures) {
      console.error(`❌ [Cleanup] stage failed: ${failure.stage} - ${failure.message}`);
    }
    console.error(
      `❌ [Ingest Failure] Cleanup did not complete: ${cleanupFailures.length} stage(s) failed. Exiting non-zero.`
    );
    await heartbeat.error();
    process.exit(1);
  }

  if (shouldFailShard(summary)) {
    console.error(
      `❌ [Ingest Failure] A source crossed its write-error budget: ${summary.totalFailed} job write errors in total, ${summary.toleratedWriteErrors || 0} tolerated inside budget. Exiting non-zero.`
    );
    await heartbeat.error();
    process.exit(1);
  }

  await heartbeat.ok();
}

// Sentry cron check-in (31 Dec 2026). The monitor "ingest" alerts when a scheduled fire never reports in, which is
// the failure this pipeline has produced most often: a run that never starts throws nothing. The heartbeat opens at
// the start of the run, closes ok when the run finishes, and closes error on the two explicit failure exits and in
// the catch below. A path that exits without either is still caught by the monitor's max runtime.
let heartbeat: CronHeartbeat = { async ok() {}, async error() {} };

const isMainScript =
  Boolean(process.argv[1]) &&
  (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) ||
    process.argv[1].endsWith('ingest.ts') ||
    process.argv[1].endsWith('ingest.js'));

if (isMainScript) {
  heartbeat = startCronHeartbeat('ingest');
  main().catch(async (err) => {
    console.error('Fatal Ingestion Pipeline Failure:', err);
    // Record the failure before exiting: a thrown run must not look like a run that never started.
    try {
      await activeRunRecord?.();
    } catch (recordErr: any) {
      console.warn(`   \u26a0\ufe0f ingest_runs failure record NOT written: ${recordErr?.message || recordErr}`);
    }
    await heartbeat.error();
    process.exit(1);
  });
}
