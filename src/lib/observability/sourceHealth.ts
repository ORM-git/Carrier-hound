import { isStaleRunningRow, STALE_RUN_MINUTES } from "./staleRun";

/** Why a fire covers the shard it does. `carry` chose it from what actually ran, `dispatch` means the workflow's
 *  shard input named it (a recovery fire), `rotation-fallback` means the carry could not read the records and the
 *  run-number rotation decided. Recorded rather than inferred: on 25 Dec two fires took shards the carry rule
 *  cannot explain and the row could not say which path produced them. */
export type ShardSource = "carry" | "dispatch" | "rotation-fallback";

/** Source-health classification. Pure and deterministic: caller supplies
 * measured run rows and a sampled time. */
export interface IngestRunCoverage {
  cycle_id?: string | null;
  shard_id?: number | null;
  /** Which path chose `shard_id`. Null when the fire did not say, which is every row written before this field. */
  shard_source?: ShardSource | null;
  expected_shards?: number | null;
  /** Shard ids this cycle claims to cover. A light run covers a rotating pair of the twelve shards,
   *  so its cycle is complete with two rows. Absent means the cycle claims every id in
   *  0..expected_shards-1 (a full run). */
  covered_shards?: number[] | null;
  /** Shard ids this cycle's fires recorded as FINISHED - `shard_progress.complete: true` on the row the fire wrote when
   *  it ended. This is the set the counter is derived from: a fire that set out to cover a shard and stopped on the
   *  deadline has covered it and has not finished it, and only one of those two facts is coverage (28 Dec 2026). */
  completed_shards?: number[] | null;
  /** `completed_shards.length`, written so a reader does not have to count it. */
  shards_completed?: number | null;
  /** Where the visit stopped, written by the fire that ran the shard. `complete` is the only field in the row that says
   *  a shard finished its slice, and it is what `completed_shards` is built from. */
  shard_progress?: { complete?: boolean | null; [key: string]: unknown } | null;
  /** Set on the row that OPENED a new cycle when the cycle before it closed with shards that never finished. The
   *  counter resets per cycle, and without this the reset would be the only trace of a cycle that never got there. */
  cycle_closed_incomplete?: boolean | null;
  /** When this shard started. A cycle's start is the earliest of these in it, not a guess. */
  shard_started_at?: string | null;
  /** The machine's shard count for this cycle, which is what the freshness number is measured against. */
  total_shards_in_cycle?: number | null;
  /** Shards of this cycle still to run after this fire. */
  shards_remaining?: number | null;
  /** When the cycle is expected to complete, from the measured mean shard time. An ESTIMATE by name: a
   *  dashboard must not read it as a promise, and it moves whenever the machine or the source set does. */
  cycle_completes_at_estimate?: string | null;
  /** How often one board is revisited once a cycle takes this long. The freshness number, stated in the
   *  record rather than left for a reader to derive. */
  board_freshness_hours_estimate?: number | null;
  /** Set on the row a run writes when it STARTS (status "running", finished_at null). Such a row is not evidence
   *  that a shard reported and must never be counted as one; it is skipped by every evaluator below. */
  in_flight?: boolean;
  /**
   * The GitHub run that wrote this row (27 Dec 2026). `cycle_id` is the CYCLE's id, which spans about eleven fires,
   * so before this field nothing on a row named the fire that produced it - a search for a run id found nothing, and
   * two readers treated the cycle id as a fire id. Null on every row written before this field existed, and on a run
   * outside GitHub Actions; a reader must fall back to `cycle_id` for those.
   */
  github_run_id?: string | null;
  /** The attempt of that run, so a re-run is distinguishable from the fire it replaced. */
  github_run_attempt?: string | null;
}

/** A row a run wrote when it started and has not finished: not a completed shard, not a failed one. */
export function isInFlightRun(run: IngestRunSnapshot, now: Date = new Date()): boolean {
  if (!run) return false;
  // A `running` row older than the job timeout is a row a dead process left open, not work in progress (21 Dec). It
  // stopped being evidence the moment the job that would have closed it was killed, and reading it as live is what let
  // one hung fire make the gate say "a run is in progress" for hours. staleRun.ts holds the bound and says why it is
  // the job timeout rather than the in-code deadline.
  if (run.status === "running") return !isStaleRunningRow(run as any, now);
  return Boolean(extractRunCoverage(run)?.in_flight);
}

/** Sanitize a declared shard set: whole numbers >= 0, deduplicated, ascending. */
export function normalizeShardIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const ids = raw
    .map((v) => (typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN))
    .filter((v) => Number.isSafeInteger(v) && v >= 0) as number[];
  return Array.from(new Set(ids)).sort((a, b) => a - b);
}

/** Measured mean wall time of one ingest shard: 38 rows across 10-12 Dec 2026, 64.1 minutes (s6 58.3 to s8 68.0).
 *  Used only for an estimate that is named as one. Re-measure it when max-parallel, the shard count or the source
 *  set changes, because the whole point of recording it is that a reader can see what the coverage claim costs. */
export const MEASURED_MINUTES_PER_SHARD = 64.1;

/** The shard count a fire's cycle is measured against: the machine's shard count when the run has one, else the
 *  scheduled default of twelve, else a single-shard run. One rule, used by buildRunCoverage and by the read that
 *  finds the fire's predecessor, so the two cannot disagree about which rows belong to the same cycle scheme. */
export function cycleShardCount(totalShards: number | null | undefined, isScheduledRun: boolean): number {
  const total = typeof totalShards === "number" && totalShards > 0 ? totalShards : null;
  return total ?? (isScheduledRun ? 12 : 1);
}

export interface RunCoverageInput {
  cycleId: string;
  shardId: number | null;
  totalShards: number | null;
  isScheduledRun: boolean;
  /** Which path chose the shard, when the caller knows it. Absent leaves the field null rather than guessed. */
  shardSource?: ShardSource | null;
  /** Shards this run actually covers; empty/absent keeps the full-run claim. */
  coveredShards?: readonly number[] | null;
  /** When this fire started, for the completion estimate. Absent leaves the estimate null rather than invented. */
  shardStartedAt?: string | null;
  /**
   * What the previous fires of this cycle recorded, when the caller has read it. A fire continues that cycle if it
   * covers a shard the cycle has not covered yet; otherwise it starts a new one. Without this every fire carries its
   * own run id as the cycle id and recomputes "11 remaining", so the counter and the completion estimate never
   * advance. Read with `readCycleProgress`, which also keeps other lanes' cycles out.
   */
  previousCycle?: CycleProgress | null;
  /**
   * Whether THIS fire's shard finished its slice, as the fire recorded it in `shard_progress.complete`. Null or absent
   * on the row a run writes when it starts, because nothing has finished yet - a different statement from "it finished
   * and did not complete", which is false.
   */
  shardComplete?: boolean | null;
  /**
   * The GitHub run writing this row (27 Dec 2026). Not the cycle id: the cycle spans about eleven fires, so this is the
   * only field that says which fire a row belongs to. Absent outside Actions, and never invented.
   */
  githubRunId?: string | null;
  /** The attempt of that run, when the caller knows it. */
  githubRunAttempt?: string | null;
}

function coverageTiming(startedAt: string | null | undefined, expected: number, covered: number) {
  const remaining = Math.max(0, expected - covered);
  const freshness = Math.round((expected * MEASURED_MINUTES_PER_SHARD) / 6) / 10; // hours, one decimal
  if (!startedAt) return { shards_remaining: remaining, cycle_completes_at_estimate: null, board_freshness_hours_estimate: freshness };
  const started = Date.parse(startedAt);
  if (!Number.isFinite(started)) return { shards_remaining: remaining, cycle_completes_at_estimate: null, board_freshness_hours_estimate: freshness };
  const completes = new Date(started + remaining * MEASURED_MINUTES_PER_SHARD * 60_000).toISOString();
  return { shards_remaining: remaining, cycle_completes_at_estimate: completes, board_freshness_hours_estimate: freshness };
}

/** Build the coverage a run records about itself. A run that was asked to cover a subset (a light
 *  run) declares that subset, so the cycle is judged complete against what it set out to do rather
 *  than against the whole shard count it never claimed. */
export function buildRunCoverage(input: RunCoverageInput): IngestRunCoverage {
  // The fire's own identity, carried on every row it writes (27 Dec 2026). Absent outside GitHub Actions, and absent
  // on rows written before this field - which is why every reader of it falls back rather than trusting it.
  const fire = {
    ...(input.githubRunId ? { github_run_id: input.githubRunId } : {}),
    ...(input.githubRunAttempt ? { github_run_attempt: input.githubRunAttempt } : {}),
  };
  const total = typeof input.totalShards === "number" && input.totalShards > 0 ? input.totalShards : null;
  const declared = normalizeShardIds(input.coveredShards).filter((id) => total === null || id < total);
  // expected_shards stays this run's own claim (a light run claims its subset); total_shards_in_cycle is the
  // machine's shard count, and the timing is measured against that, because "when is a board seen again" is a
  // question about the whole cycle, not about what one fire set out to do.
  const cycleShards = cycleShardCount(total, input.isScheduledRun);
  // Continue the previous fire's cycle when this fire adds a shard it has not covered. Owner, 14 Dec: the shard-8 and
  // shard-9 fires both said "11 remaining" because the cycle id was `<run_id>-1`, so the counter could never show a
  // cycle advancing and the completion estimate was per-fire arithmetic that never moved.
  //
  // What continues a cycle and what counts as covered are two different questions, and until 28 Dec 2026 this answered
  // both with the declared set. `covered_shards` stays what the cycle's fires SET OUT to cover - it is the set the
  // health gate judges a cycle's expected shards against, so it keeps that meaning - while the counter is now built
  // from `shard_progress.complete`. A fire that set out to cover a shard and stopped on the deadline covered it and did
  // not finish it, and only the second of those is coverage. With every fire ending at 101-105 minutes the old counter
  // reached "0 remaining" on a cycle in which no shard had finished, which is the one reading a coverage number must
  // never give.
  const previous = input.previousCycle ?? null;
  const previousAttempted = previous ? normalizeShardIds(previous.attempted) : [];
  const previousCompleted = previous ? normalizeShardIds(previous.completed) : [];
  const continuesCycle =
    previous !== null &&
    previousAttempted.length > 0 &&
    previousAttempted.length < cycleShards &&
    declared.length > 0 &&
    declared.every((id) => !previousAttempted.includes(id));
  const cycleId = continuesCycle ? previous!.cycleId : input.cycleId;
  const accumulated = continuesCycle ? normalizeShardIds([...previousAttempted, ...declared]) : declared;
  // A shard counts as covered only when its own run said it finished. A start row carries no `shardComplete`, because
  // the fire has not finished anything yet.
  const completed = continuesCycle
    ? normalizeShardIds([...previousCompleted, ...(input.shardComplete === true ? declared : [])])
    : input.shardComplete === true ? declared : [];
  // A cycle that closed with shards still unfinished says so on the row that opened the next one: the counter resets
  // per cycle by design, and without this the reset would be the only trace of a cycle that never got there.
  const closedIncomplete =
    previous !== null &&
    !continuesCycle &&
    previousAttempted.length >= cycleShards &&
    previousCompleted.length < cycleShards;
  if (declared.length === 0) {
    // A full run is its own claim over every shard of its cycle, so its row counts them all unless the run says it
    // stopped short. There is no carry to be honest about here: no other row wrote shards for this cycle.
    const full = input.shardComplete === false ? [] : Array.from({ length: cycleShards }, (_, i) => i);
    return {
      ...fire,
      cycle_id: cycleId,
      shard_id: input.shardId ?? 0,
      shard_source: input.shardSource ?? null,
      expected_shards: cycleShards,
      total_shards_in_cycle: cycleShards,
      shard_started_at: input.shardStartedAt ?? null,
      completed_shards: full,
      shards_completed: full.length,
      ...(closedIncomplete ? { cycle_closed_incomplete: true } : {}),
      ...coverageTiming(input.shardStartedAt, cycleShards, full.length),
    };
  }
  return {
    ...fire,
    cycle_id: cycleId,
    shard_id: input.shardId ?? declared[0],
    shard_source: input.shardSource ?? null,
    expected_shards: declared.length,
    covered_shards: accumulated,
    total_shards_in_cycle: cycleShards,
    shard_started_at: input.shardStartedAt ?? null,
    completed_shards: completed,
    shards_completed: completed.length,
    ...(closedIncomplete ? { cycle_closed_incomplete: true } : {}),
    ...coverageTiming(input.shardStartedAt, cycleShards, completed.length),
  };
}

/** How many earlier rows the cycle read looks through. One cycle is twelve fires, the two lanes interleave at most one
 *  row per fire, and the read walks back through the newest cycle only, so two cycles plus slack is 30; 40 keeps it a
 *  single small page rather than a scan. */
const CYCLE_PROGRESS_PAGE = 40;

/** The cycle id the Python pipeline mints for its own rows (`<run_id>-python`, scripts/scraper/run_ingestion.py). */
const PYTHON_LANE_CYCLE = /-python$/i;

/**
 * Whether a row's cycle is the same scheme as this fire's, so continuing it would mean something.
 *
 * Both lanes write ingest_runs, in the same column, with different cycle schemes: a TypeScript fire claims twelve
 * shards and records `total_shards_in_cycle`; the Python pipeline claims two cohorts and records only
 * `expected_shards`. Carrying the Python lane's cycle into a fire produced a real wrong row on 15 Dec - the 06:08Z
 * fire recorded cycle 49471569099-python with covered [0,1,3] instead of 49445552250-1 with [1,2,3], so the
 * shard count was right by arithmetic and the cycle identity was another pipeline's.
 *
 * The scheme is the load-bearing test: a row with no `total_shards_in_cycle`, or one measured against a different
 * shard count, is not this fire's predecessor. The id suffix is a second, independent signal, so a Python row that
 * later gains a shard count still cannot be mistaken for a TypeScript cycle.
 */
export function isSameCycleScheme(coverage: IngestRunCoverage | null | undefined, cycleShards: number): boolean {
  if (!coverage || typeof coverage !== "object") return false;
  const cycleId = typeof coverage.cycle_id === "string" ? coverage.cycle_id : "";
  if (!cycleId) return false;
  if (PYTHON_LANE_CYCLE.test(cycleId)) return false;
  return typeof coverage.total_shards_in_cycle === "number" && coverage.total_shards_in_cycle === cycleShards;
}

/**
 * What the previous fires of this cycle recorded: which shards they set out to cover, and which of them finished.
 *
 * Owner, 14 Dec: the shard-8 fire and the shard-9 fire that followed each reported `shards_remaining: 11`, because the
 * cycle id is `<run_id>-1` - every fire looked like the first of a brand new cycle. The rotation was right; the counter
 * could not see across fires. One small read at start and at finish is cheaper than a counter nobody can trust.
 *
 * Owner, 15 Dec: that first fix still read the newest row by `started_at`, and at finish the newest row is the fire's
 * OWN start row - the one it wrote with `in_flight: true` before it did any work. Its `covered_shards` already holds
 * this fire's shard, so `continuesCycle` was false on every fire and each one minted a fresh cycle id with "11
 * remaining". The two fires after that merge show it in production: 696060fc (21:08Z, cycle 49393052399-1, covered
 * [11]) and 1a0ee361 (00:08Z, cycle 49426091074-1, covered [0]). `beforeStartedAt` is this run's own start, and the
 * read takes rows strictly earlier than it: a fire sees its predecessor and never itself.
 *
 * 28 Dec: it returns the whole cycle, not one row's coverage, because the counter is now built from what each of the
 * cycle's runs recorded about its own shard. `attempted` is what the cycle set out to cover, which decides whether a
 * fire continues it; `completed` is the shards whose run recorded `shard_progress.complete: true`, which is the only
 * thing that counts as coverage. A cycle is anchored on the newest same-scheme row and walked back while the cycle id
 * matches, so the previous cycle's completions can never be counted into this one.
 */
export interface CycleProgress {
  /** The cycle id of the newest same-scheme row: the cycle this fire would continue. */
  cycleId: string;
  /** Shards the cycle's fires declared, whether or not they finished. */
  attempted: number[];
  /** Shards whose own run recorded that it finished its slice. */
  completed: number[];
}

export async function readCycleProgress(
  supabase: any,
  beforeStartedAt: string | null | undefined,
  cycleShards: number
): Promise<CycleProgress | null> {
  if (!supabase) return null;
  try {
    let query = supabase
      .from('ingest_runs')
      .select('per_source_counts')
      .order('started_at', { ascending: false })
      .limit(CYCLE_PROGRESS_PAGE);
    if (beforeStartedAt) query = query.lt('started_at', beforeStartedAt);
    const { data } = await query;
    const rows: any[] = Array.isArray(data) ? data : data ? [data] : [];
    const sameScheme = rows
      .map((run) => run?.per_source_counts?.coverage)
      .filter((cov) => isSameCycleScheme(cov, cycleShards)) as IngestRunCoverage[];
    const anchor = sameScheme[0];
    if (!anchor) return null;
    const cycleId = String(anchor.cycle_id);
    const attempted: number[] = [];
    const completed: number[] = [];
    for (const cov of sameScheme) {
      if (String(cov.cycle_id) !== cycleId) continue;
      const shard = typeof cov.shard_id === 'number' ? cov.shard_id : null;
      const declared = normalizeShardIds(cov.covered_shards);
      attempted.push(...(declared.length > 0 ? declared : shard !== null ? [shard] : []));
      // The row's own record of whether its shard finished. A row written before `shard_progress` existed cannot say,
      // and an absent record is not a completion.
      if (shard !== null && cov.shard_progress?.complete === true) completed.push(shard);
    }
    return { cycleId, attempted: normalizeShardIds(attempted), completed: normalizeShardIds(completed) };
  } catch {
    return null;
  }
}

/** The largest gap between completed ingest cycles inside the window, plus the gap still open from the newest one
 * to now. A stale-success check asks "how old is the last success right now", which is sampled once a day: a 23-hour
 * gap that opens at 05:00 and closes at 04:00 the next morning reads healthy at 04:30, because by then the last
 * success is recent again. The gap is the thing that happened; the age is only a sample of it. */
export interface SuccessGapResult {
  status: "ok" | "exceeded" | "insufficient";
  /** Hours, one decimal. Null when there is nothing to measure. */
  maxGapHours: number | null;
  /** The two ends of the largest gap. `to` is the reference time for a gap that has not closed. */
  from: string | null;
  to: string | null;
  thresholdHours: number;
  /** Completed cycles the gap was measured between. */
  successes: number;
}

/** A cycle that finished and wrote rows. "warning" means some source warned but the shard still ingested. */
const isCompletedCycle = (run: IngestRunSnapshot): boolean => run?.status === "success" || run?.status === "warning";

export function evaluateSuccessGaps(
  runs: IngestRunSnapshot[],
  policy: { maxGapHours: number; windowHours?: number },
  now: string | Date = new Date()
): SuccessGapResult {
  const ref = now instanceof Date ? now.getTime() : Date.parse(now);
  const thresholdHours = policy.maxGapHours;
  const windowMs = (policy.windowHours ?? 7 * 24) * 60 * 60 * 1000;
  const points: number[] = [];
  for (const run of runs ?? []) {
    if (!isCompletedCycle(run) || !run.finished_at) continue;
    const at = Date.parse(run.finished_at);
    if (!Number.isFinite(at) || at > ref || at < ref - windowMs) continue;
    points.push(at);
  }
  points.sort((a, b) => a - b);
  if (points.length === 0) {
    return { status: "insufficient", maxGapHours: null, from: null, to: null, thresholdHours, successes: 0 };
  }
  let maxMs = 0;
  let fromMs = points[0];
  let toMs = points[0];
  for (let i = 1; i < points.length; i++) {
    const gap = points[i] - points[i - 1];
    if (gap > maxMs) {
      maxMs = gap;
      fromMs = points[i - 1];
      toMs = points[i];
    }
  }
  // The gap that has not closed yet is the one that matters most: nothing has completed since.
  const open = ref - points[points.length - 1];
  if (open > maxMs) {
    maxMs = open;
    fromMs = points[points.length - 1];
    toMs = ref;
  }
  const maxGapHours = Math.round((maxMs / 3600000) * 10) / 10;
  return {
    status: maxGapHours > thresholdHours ? "exceeded" : "ok",
    maxGapHours,
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    thresholdHours,
    successes: points.length,
  };
}

export interface IngestRunSnapshot {
  started_at?: string | null;
  finished_at?: string | null;
  status?: string | null;
  coverage?: IngestRunCoverage | null;
  per_source_counts?: unknown;
  /**
   * The row's `error`, read so a run written before the watchdog marker existed can still be recognised (27 Dec 2026).
   * The watchdog's note is the only trace those rows carry.
   */
  error?: string | null;
  /**
   * The boards a run lost, on their own column since migration 20261221a. `[]` means the run answered and lost none;
   * null or absent means the row cannot say (written before the migration), and the JSONB is read instead.
   */
  blocked_boards?: unknown;
}

/**
 * Floor for the intermittent-failure rule, independent of maxFailuresInWindow.
 *
 * A single failure inside a six-cycle window is what the consecutive rule is for. The intermittent rule exists to
 * catch a source that keeps flapping, and at a threshold of 1 it is just the consecutive rule under another name: it
 * would flip status on every transient blip, and an alert that fires on blips becomes noise and then gets ignored.
 */
export const MIN_INTERMITTENT_FAILURES = 2;

export interface SourceHealthPolicy {
  maxFailuresInWindow: number;
  staleAfterHours: number;
  cycleDeadlineMinutes?: number;
  /**
   * How many completed cycles the intermittent-failure rule looks back over. Defaults to max(6, threshold * 2), where
   * threshold is max(MIN_INTERMITTENT_FAILURES, maxFailuresInWindow). The window slides: it is recomputed from the
   * cycles on every evaluation, so it clears itself as the failures age out and cannot reintroduce the
   * stuck-degraded state the consecutive rule fixed. The rule only speaks once it has a full window of evidence.
   */
  failureWindowCycles?: number;
}

export interface SourceHealthResult {
  status: "healthy" | "degraded" | "no_data" | "invalid" | "in_progress" | "incomplete";
  reason?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  consecutiveFailures?: number;
  staleAfterHours?: number;
  /** Set by the intermittent rule: how many completed cycles the decision looked back over. */
  failureWindowCycles?: number;
}

export function extractRunCoverage(run: IngestRunSnapshot): IngestRunCoverage | null {
  if (run?.coverage && typeof run.coverage === "object") {
    return run.coverage;
  }
  if (run?.per_source_counts && typeof run.per_source_counts === "object") {
    const psc = run.per_source_counts as Record<string, unknown>;
    if (psc.coverage && typeof psc.coverage === "object") {
      return psc.coverage as IngestRunCoverage;
    }
  }
  return null;
}

/** The health window is newest first. Check intervening fires even after recovery. */
export function workdayYieldWarnings(runs: IngestRunSnapshot[], now: string): string[] {
  type Counts = { boards: number; boards_failed: number; fetched: number; verified: number };
  const previous = new Map<number, Counts>();
  const warnings: string[] = [];
  const since = Date.parse(now) - 24 * 60 * 60 * 1000;
  for (const run of runs.slice().reverse()) {
    const shard = extractRunCoverage(run)?.shard_id;
    const counts = run.per_source_counts as { summary?: { families?: { workday?: Counts } } } | null;
    const current = counts?.summary?.families?.workday;
    const time = Date.parse(run.finished_at ?? "");
    if (typeof shard !== "number" || !Number.isFinite(time) || !current || current.boards <= 0) continue;
    const { boards, boards_failed: failed, fetched, verified } = current;
    if (![boards, failed, fetched, verified].every(n => Number.isSafeInteger(n) && n >= 0)) continue;
    const prior = previous.get(shard);
    previous.set(shard, current);
    if (time < since || time > Date.parse(now)) continue;
    const drop = prior && prior.boards === boards && prior.verified > 0 &&
      verified * 2 <= prior.verified && fetched < prior.fetched;
    if (!drop && failed * 2 <= boards) continue;
    const baseline = prior && prior.boards === boards
      ? ` (previous fetched=${prior.fetched}, verified=${prior.verified}, failed=${prior.boards_failed})` : "";
    warnings.push(`Workday shard ${shard} at ${new Date(time).toISOString()}: fetched=${fetched}, verified=${verified}, failed=${failed}/${boards}${baseline}`);
  }
  return warnings;
}

interface CycleInfo {
  cycleId: string;
  expectedShards: number;
  /** Explicit shard ids the cycle claimed, when a run declared them. Null: 0..expectedShards-1. */
  expectedShardIds: Set<number> | null;
  shards: Map<number, IngestRunSnapshot>;
  latestFinishedAt: number;
  earliestStartedAt: number;
}

export interface CycleEvaluation {
  cycleId: string;
  expectedShards: number;
  isComplete: boolean;
  isInProgress: boolean;
  isOverdue: boolean;
  isHealthy: boolean;
  missingShards: number[];
  failedShards: number[];
  /** Shards that finished with status "warning" (ingest wrote it because some source warned). Not failures. */
  warningShards?: number[];
  /**
   * Shards whose run needed the deadline watchdog (27 Dec 2026). Not failures, and not clean visits either: the run
   * only reaches the watchdog when a source is still in flight past the deadline, and a run that hung on a board
   * tells a reader nothing good about that board whatever status it closed with.
   */
  watchdogShards?: number[];
  reason?: string;
  latestFinishedAt: number;
  earliestStartedAt: number;
}

/**
 * What the deadline watchdog recorded on a run, when it fired (27 Dec 2026).
 *
 * The ingest writes it into `coverage.watchdog` in the same update that records the run, so a hang is a fact on the
 * ledger rather than a sentence in a log. Rows written before the marker existed are recognised by the note the
 * watchdog leaves in `error` - "run watchdog" - because for those rows that note is the only trace there is.
 */
export interface WatchdogFiring {
  cycleId: string | null;
  shardId: number;
  firedAt: string | null;
  sourceId: string | null;
  finishedAt: string | null;
}

export interface WatchdogReading {
  /** fired: the newest completed cycle needed the watchdog. none: it answered and did not. unknown: nothing to read. */
  status: "fired" | "none" | "unknown";
  cycleId: string | null;
  firings: WatchdogFiring[];
  reason?: string;
}

/** The watchdog marker on one run, or null when the run never needed it. */
export function runWatchdogFiring(run: IngestRunSnapshot): { firedAt: string | null; sourceId: string | null } | null {
  const coverage = extractRunCoverage(run) as Record<string, unknown> | null;
  const raw = coverage && typeof coverage === "object" ? (coverage as Record<string, unknown>).watchdog : null;
  if (raw && typeof raw === "object") {
    const marker = raw as Record<string, unknown>;
    const firedAt = typeof marker.fired_at === "string" ? marker.fired_at : typeof marker.firedAt === "string" ? marker.firedAt : null;
    const sourceId = typeof marker.source_id === "string" ? marker.source_id : typeof marker.sourceId === "string" ? marker.sourceId : null;
    return { firedAt, sourceId };
  }
  const error = typeof run?.error === "string" ? run.error : "";
  if (error.includes("run watchdog")) return { firedAt: null, sourceId: null };
  return null;
}

const runStamp = (run: IngestRunSnapshot): number => {
  const parsed = Date.parse(String(run?.finished_at || run?.started_at || ""));
  return Number.isFinite(parsed) ? parsed : -Infinity;
};

/**
 * Whether the newest completed cycle needed the watchdog, read the way blocked boards are read: one cycle, named.
 *
 * A cycle is the unit because a run that needed the watchdog is a fact about one shard of one cycle, and the gate
 * speaks about the cycle it is judging. Rows written before the marker existed are recognised by their error text, so
 * the reading does not go blind on the history it already has.
 */
export function evaluateWatchdogRuns(runs: readonly IngestRunSnapshot[]): WatchdogReading {
  const list = Array.isArray(runs) ? runs.filter((r) => r && typeof r === "object") : [];
  const completed = list.filter((r) => !(r.status === "running" && !r.finished_at));
  if (completed.length === 0) {
    return { status: "unknown", cycleId: null, firings: [], reason: "no completed ingest run in the window" };
  }
  const newest = completed.reduce((a, b) => (runStamp(b) >= runStamp(a) ? b : a));
  const newestCoverage = extractRunCoverage(newest);
  const cycleId = typeof newestCoverage?.cycle_id === "string" ? String(newestCoverage.cycle_id) : null;
  const cycleRows = cycleId
    ? completed.filter((r) => {
        const coverage = extractRunCoverage(r);
        return typeof coverage?.cycle_id === "string" && String(coverage.cycle_id) === cycleId;
      })
    : [newest];

  const firings: WatchdogFiring[] = [];
  for (const run of cycleRows) {
    const firing = runWatchdogFiring(run);
    if (!firing) continue;
    const coverage = extractRunCoverage(run);
    firings.push({
      cycleId,
      shardId: typeof coverage?.shard_id === "number" ? coverage.shard_id : 0,
      firedAt: firing.firedAt,
      sourceId: firing.sourceId,
      finishedAt: typeof run?.finished_at === "string" ? run.finished_at : null,
    });
  }
  return { status: firings.length > 0 ? "fired" : "none", cycleId, firings };
}

export function evaluateCycleHealth(
  c: CycleInfo,
  now: number,
  cycleDeadlineMinutes: number
): CycleEvaluation {
  const expectedShardIds = c.expectedShardIds
    ? Array.from(c.expectedShardIds).sort((a, b) => a - b)
    : Array.from({ length: c.expectedShards }, (_, i) => i);
  const missingShards: number[] = [];
  for (const s of expectedShardIds) {
    if (!c.shards.has(s)) {
      missingShards.push(s);
    }
  }

  // scripts/ingest.ts writes status "success", "warning" (some source warned, rows were still ingested) or "failed".
  // "warning" is a finished shard, not a failing one. "failed", "running", null and any unknown value still fail.
  const failedShards: number[] = [];
  const warningShards: number[] = [];
  // A shard that never finished is its own case (21 Dec). It used to be skipped as in flight; now that a row past the
  // job timeout stops counting as live, it reaches this loop with status "running" and was listed under "failing
  // shard(s)" by id - and a shard id of 0 read as "0 failures" in the one string a person actually reads.
  const unfinishedShards: Array<{ shardId: number; startedAt: string | null }> = [];
  c.shards.forEach((r, sId) => {
    if (r.status === "warning") {
      warningShards.push(sId);
    } else if (r.status === "running" && !r.finished_at) {
      unfinishedShards.push({ shardId: sId, startedAt: (r.started_at as string | null) ?? null });
    } else if (r.status !== "success") {
      failedShards.push(sId);
    }
  });

  const isComplete = missingShards.length === 0;
  const cycleRefTime = c.earliestStartedAt;
  const elapsedMinutes = (now - cycleRefTime) / (60 * 1000);
  const isOverdue = elapsedMinutes > cycleDeadlineMinutes;

  if (failedShards.length > 0) {
    return {
      cycleId: c.cycleId,
      expectedShards: c.expectedShards,
      isComplete,
      isInProgress: false,
      isOverdue,
      isHealthy: false,
      missingShards,
      failedShards: [...failedShards, ...unfinishedShards.map((u) => u.shardId)],
      reason: `Cycle ${c.cycleId} had failing shard(s): ${failedShards.join(", ")}.`,
      latestFinishedAt: c.latestFinishedAt,
      earliestStartedAt: c.earliestStartedAt,
    };
  }

  // No shard reported a failure, but one never finished and is past its bound: that is a dead run, not a quiet cycle,
  // and the reason has to say so in words a reader cannot mistake for a count.
  if (unfinishedShards.length > 0) {
    const named = unfinishedShards
      .map((u) => `shard ${u.shardId}${u.startedAt ? ` started ${u.startedAt}` : ""}`)
      .join(", ");
    return {
      cycleId: c.cycleId,
      expectedShards: c.expectedShards,
      isComplete,
      isInProgress: false,
      isOverdue,
      isHealthy: false,
      missingShards,
      failedShards: unfinishedShards.map((u) => u.shardId),
      reason: `Cycle ${c.cycleId} has a run that never finished: ${named}, past the ${STALE_RUN_MINUTES}-minute bound.`,
      latestFinishedAt: c.latestFinishedAt,
      earliestStartedAt: c.earliestStartedAt,
    };
  }

  // A run that needed the deadline watchdog is not a clean visit, whatever status it closed with (27 Dec 2026). The
  // watchdog fires only when a source is still in flight ten minutes past the source deadline, and the run then
  // usually records itself - so the row says `warning`, the rule above calls it a finished shard, and the gate reads a
  // clean cycle. Measured on 25 Dec: a run hung on greenhouse-albedo, closed warning, and nothing noticed.
  const watchdogShards = Array.from(c.shards.entries())
    .filter(([, run]) => runWatchdogFiring(run) !== null)
    .map(([shardId]) => shardId);
  if (watchdogShards.length > 0) {
    const named = watchdogShards
      .map((shardId) => {
        const firing = runWatchdogFiring(c.shards.get(shardId) as IngestRunSnapshot);
        const source = firing?.sourceId ? `, ${firing.sourceId} in flight` : "";
        const at = firing?.firedAt ? ` at ${firing.firedAt}` : "";
        return `shard ${shardId}${source}${at}`;
      })
      .join("; ");
    return {
      cycleId: c.cycleId,
      expectedShards: c.expectedShards,
      isComplete,
      isInProgress: false,
      isOverdue,
      isHealthy: false,
      missingShards,
      failedShards: [],
      warningShards,
      watchdogShards,
      reason: `Cycle ${c.cycleId} needed the run watchdog: ${named}. A run that needed the watchdog is not a clean visit, whatever status it closed with.`,
      latestFinishedAt: c.latestFinishedAt,
      earliestStartedAt: c.earliestStartedAt,
    };
  }

  if (isComplete) {
    return {
      cycleId: c.cycleId,
      expectedShards: c.expectedShards,
      isComplete: true,
      isInProgress: false,
      isOverdue: false,
      isHealthy: true,
      missingShards: [],
      failedShards: [],
      warningShards,
      latestFinishedAt: c.latestFinishedAt,
      earliestStartedAt: c.earliestStartedAt,
    };
  }

  // Missing shards, no failures
  if (isOverdue) {
    return {
      cycleId: c.cycleId,
      expectedShards: c.expectedShards,
      isComplete: false,
      isInProgress: false,
      isOverdue: true,
      isHealthy: false,
      missingShards,
      failedShards: [],
      reason: `Cycle ${c.cycleId} is overdue (${Math.round(elapsedMinutes)}m > ${cycleDeadlineMinutes}m) and incomplete: expected ${expectedShardIds.length} shards, received ${c.shards.size} (missing shard(s): ${missingShards.join(", ")}).`,
      latestFinishedAt: c.latestFinishedAt,
      earliestStartedAt: c.earliestStartedAt,
    };
  }

  // Missing shards, no failures, inside allowed deadline window: in progress!
  return {
    cycleId: c.cycleId,
    expectedShards: c.expectedShards,
    isComplete: false,
    isInProgress: true,
    isOverdue: false,
    isHealthy: true,
    missingShards,
    failedShards: [],
    reason: `Cycle ${c.cycleId} is in progress (${c.shards.size}/${c.expectedShards} shards completed).`,
    latestFinishedAt: c.latestFinishedAt,
    earliestStartedAt: c.earliestStartedAt,
  };
}

/**
 * Unhealthy without a single failed shard: the cycle ran out of time before it finished, or never started at all.
 * That is a gap, not a failure - a dispatch cancelled two seconds after it was created leaves no ingest_runs row,
 * so the check sees missing shards rather than a cancelled run. Counting the absence as a failure is what turned
 * four incomplete cycles into "4 of the last 6 cycles failed" on 2026-12-12 when nothing had failed.
 */
function isIncompleteOnly(c: CycleEvaluation): boolean {
  return !c.isHealthy && !c.isInProgress && c.failedShards.length === 0;
}

export function evaluateSourceHealth(
  runs: readonly IngestRunSnapshot[],
  policy: SourceHealthPolicy,
  nowIso: string
): SourceHealthResult {
  // The caller's sampled clock, so a fixture written months ago is judged against the time it was written for and a
  // live row is judged against now. Using the wall clock inside a pure evaluator is what made the age rule invisible
  // to every test that supplies its own `now`.
  const sampledNow = Number.isFinite(Date.parse(nowIso)) ? new Date(nowIso) : new Date();
  if (!Array.isArray(runs)) return { status: "invalid", reason: "runs must be an array." };
  if (
    !Number.isSafeInteger(policy.maxFailuresInWindow) ||
    policy.maxFailuresInWindow < 1 ||
    !Number.isFinite(policy.staleAfterHours) ||
    policy.staleAfterHours <= 0 ||
    (policy.cycleDeadlineMinutes !== undefined &&
      (!Number.isFinite(policy.cycleDeadlineMinutes) || policy.cycleDeadlineMinutes <= 0)) ||
    (policy.failureWindowCycles !== undefined &&
      (!Number.isSafeInteger(policy.failureWindowCycles) || policy.failureWindowCycles < 1))
  ) {
    return { status: "invalid", reason: "Policy must have positive failure and staleness thresholds." };
  }
  const now = Date.parse(nowIso);
  if (!Number.isFinite(now)) return { status: "invalid", reason: "nowIso must be a valid timestamp." };
  if (runs.length === 0) return { status: "no_data" };

  let anyValidTimestamp = false;
  for (const run of runs) {
    const stamp = Date.parse(String(run?.finished_at || run?.started_at || ""));
    if (Number.isFinite(stamp)) {
      anyValidTimestamp = true;
      break;
    }
  }
  if (!anyValidTimestamp) {
    return { status: "invalid", reason: "Run rows lack valid timestamps." };
  }

  const cyclesMap = new Map<string, CycleInfo>();

  runs.forEach((run, idx) => {
    // A start row (status "running", finished_at null) is the run in progress, not a shard that reported. Counting it
    // as a failed shard would alert on every run; counting it as a completed one would claim work that has not happened.
    if (isInFlightRun(run, sampledNow)) return;
    const finishStamp = Date.parse(String(run?.finished_at || run?.started_at || ""));
    const startStamp = Date.parse(String(run?.started_at || run?.finished_at || ""));
    const stamp = Number.isFinite(finishStamp) ? finishStamp : startStamp;
    if (!Number.isFinite(stamp)) return;
    const effectiveStart = Number.isFinite(startStamp) ? startStamp : stamp;

    const cov = extractRunCoverage(run);
    const hasExplicitCycle = Boolean(cov?.cycle_id);
    const cycleId = hasExplicitCycle
      ? String(cov!.cycle_id)
      : `standalone-${run?.started_at || run?.finished_at || idx}`;
    const shardId = typeof cov?.shard_id === "number" ? cov.shard_id : 0;
    const expectedShards =
      typeof cov?.expected_shards === "number" && cov.expected_shards > 0
        ? cov.expected_shards
        : 1;

    const declaredShards = normalizeShardIds(cov?.covered_shards);

    let group = cyclesMap.get(cycleId);
    if (!group) {
      group = {
        cycleId,
        expectedShards,
        expectedShardIds: declaredShards.length > 0 ? new Set(declaredShards) : null,
        shards: new Map(),
        latestFinishedAt: stamp,
        earliestStartedAt: effectiveStart,
      };
      cyclesMap.set(cycleId, group);
    } else {
      if (expectedShards > group.expectedShards) {
        group.expectedShards = expectedShards;
      }
      // A cycle's claimed shard set is the union of what its rows declared: two light shards are a
      // complete two-shard cycle, and a full run still needs all twelve.
      if (declaredShards.length > 0) {
        const merged = new Set<number>(group.expectedShardIds ? Array.from(group.expectedShardIds) : []);
        for (const id of declaredShards) merged.add(id);
        group.expectedShardIds = merged;
      }
      group.latestFinishedAt = Math.max(group.latestFinishedAt, stamp);
      group.earliestStartedAt = Math.min(group.earliestStartedAt, effectiveStart);
    }

    const existing = group.shards.get(shardId);
    if (!existing) {
      group.shards.set(shardId, run);
    } else {
      const existingStamp = Date.parse(String(existing.finished_at || existing.started_at || ""));
      // Succeeded retry takes precedence or newer timestamp
      if (run.status === "success" || existing.status !== "success" || stamp >= existingStamp) {
        group.shards.set(shardId, run);
      }
    }
  });

  const sortedCycles = Array.from(cyclesMap.values()).sort(
    (a, b) => b.latestFinishedAt - a.latestFinishedAt
  );

  if (sortedCycles.length === 0) {
    // Every row in the window is a run still in flight (status "running", finished_at null): nothing has reported yet.
    // Without this, the evaluation below dereferences an absent cycle.
    return {
      status: "in_progress",
      reason: "No completed ingest run in the window; the newest run is still in flight.",
    };
  }

  const deadlineMinutes = policy.cycleDeadlineMinutes ?? 90;
  const evaluatedCycles = sortedCycles.map((c) => evaluateCycleHealth(c, now, deadlineMinutes));

  // Completed cycles are finalized: complete all shards, overdue timeout, or failed
  const completedCycles = evaluatedCycles.filter((c) => !c.isInProgress);

  let lastSuccessCycle: CycleEvaluation | null = null;
  let lastFailureCycle: CycleEvaluation | null = null;
  let failureCount = 0;

  for (const c of completedCycles) {
    if (c.isHealthy && c.isComplete) {
      if (!lastSuccessCycle) lastSuccessCycle = c;
    } else {
      if (!lastFailureCycle) lastFailureCycle = c;
    }
  }
  // Consecutive, as the name and the report say: the run of unhealthy cycles since the newest
  // healthy complete one. Counting every unhealthy cycle in the seven-day window kept a pipeline
  // reported as failing long after it had recovered.
  for (const c of completedCycles) {
    if (c.isHealthy && c.isComplete) break;
    failureCount++;
  }

  const latestCycle = evaluatedCycles[0];

  // Completion/deadline handling: a cycle still inside its allowed window is
  // "in progress", not failed; evaluate the most recent FINALIZED cycle.
  if (latestCycle.isInProgress) {
    const mostRecentFinalized = completedCycles[0];

    if (!mostRecentFinalized) {
      return {
        status: "in_progress",
        reason: latestCycle.reason || `Cycle ${latestCycle.cycleId} is in progress; no completed cycle exists.`,
      };
    }

    if (!mostRecentFinalized.isHealthy) {
      return {
        status: "degraded",
        reason: mostRecentFinalized.reason || "Previous finalized cycle failed.",
        lastSuccessAt: lastSuccessCycle ? new Date(lastSuccessCycle.latestFinishedAt).toISOString() : undefined,
        lastFailureAt: new Date(mostRecentFinalized.latestFinishedAt).toISOString(),
        consecutiveFailures: failureCount,
      };
    }

    const staleAfterMs = policy.staleAfterHours * 60 * 60 * 1000;
    if (now - mostRecentFinalized.latestFinishedAt > staleAfterMs) {
      return {
        status: "degraded",
        reason: `Last success is older than ${policy.staleAfterHours}h.`,
        lastSuccessAt: new Date(mostRecentFinalized.latestFinishedAt).toISOString(),
        staleAfterHours: policy.staleAfterHours,
      };
    }

    return {
      status: "healthy",
      lastSuccessAt: new Date(mostRecentFinalized.latestFinishedAt).toISOString(),
    };
  }

  // Latest cycle is finalized (completed, overdue, or has failing shards)
  if (!lastSuccessCycle) {
    return {
      status: "degraded",
      reason: latestCycle.reason || "No successful cycle in the provided window.",
      lastFailureAt: lastFailureCycle ? new Date(lastFailureCycle.latestFinishedAt).toISOString() : undefined,
      consecutiveFailures: failureCount,
    };
  }

  if (!latestCycle.isHealthy && failureCount >= policy.maxFailuresInWindow) {
    if (isIncompleteOnly(latestCycle)) {
      const incompleteCount = completedCycles.slice(0, Math.max(6, policy.maxFailuresInWindow * 2)).filter(isIncompleteOnly).length;
      // A gap is amber, but a run of gaps is a chronic outage wearing a quiet week's clothes: freshness is judged
      // independently of the verdict, so a sustained no-success period still alerts.
      const staleMs = policy.staleAfterHours * 60 * 60 * 1000;
      if (now - lastSuccessCycle.latestFinishedAt > staleMs) {
        return {
          status: "degraded",
          reason: `Last success is older than ${policy.staleAfterHours}h and ${incompleteCount} cycles did not complete since: ${latestCycle.reason || "incomplete"}`,
          lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
          staleAfterHours: policy.staleAfterHours,
        };
      }
      return {
        status: "incomplete",
        reason: `${incompleteCount} of the last ${completedCycles.length} cycles did not complete; none failed. Latest: ${latestCycle.reason || "incomplete"}`,
        lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
        consecutiveFailures: 0,
      };
    }
    return {
      status: "degraded",
      reason: latestCycle.reason || "Latest cycle is unhealthy.",
      lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
      lastFailureAt: new Date(latestCycle.latestFinishedAt).toISOString(),
      consecutiveFailures: failureCount,
    };
  }

  // Intermittent rule: the newest cycle is healthy, so the consecutive counter has reset, but the recent window still
  // shows repeated failures. That is the flap the consecutive rule cannot see. The window is recomputed from the cycles
  // on every evaluation, so it recovers on its own as those failures age out.
  const intermittentThreshold = Math.max(MIN_INTERMITTENT_FAILURES, policy.maxFailuresInWindow);
  const failureWindowCycles = policy.failureWindowCycles ?? Math.max(6, intermittentThreshold * 2);
  const recentCycles = completedCycles.slice(0, failureWindowCycles);
  // A full window of evidence, or nothing: a short history has not shown a flap yet.
  if (recentCycles.length >= failureWindowCycles) {
    const failuresInWindow = recentCycles.filter((c) => !c.isHealthy && !isIncompleteOnly(c)).length;
    const incompleteInWindow = recentCycles.filter(isIncompleteOnly).length;
    if (failuresInWindow === 0 && incompleteInWindow >= intermittentThreshold) {
      // Same count, different sentence: nothing failed, four cycles did not finish. Amber, not red - unless the
      // freshness clock says no cycle has completed successfully for longer than staleAfterHours, which is an outage.
      const staleMs2 = policy.staleAfterHours * 60 * 60 * 1000;
      if (now - lastSuccessCycle.latestFinishedAt > staleMs2) {
        return {
          status: "degraded",
          reason: `Last success is older than ${policy.staleAfterHours}h and ${incompleteInWindow} of the last ${recentCycles.length} cycles did not complete; none failed`,
          lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
          staleAfterHours: policy.staleAfterHours,
        };
      }
      return {
        status: "incomplete",
        reason: `intermittent: ${incompleteInWindow} of the last ${recentCycles.length} cycles did not complete; none failed`,
        lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
        consecutiveFailures: 0,
        failureWindowCycles: recentCycles.length,
      };
    }
    if (failuresInWindow >= intermittentThreshold) {
      const newestFailure = recentCycles.find((c) => !c.isHealthy)!;
      return {
        status: "degraded",
        reason: `intermittent: ${failuresInWindow} of the last ${recentCycles.length} cycles failed`,
        lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
        lastFailureAt: new Date(newestFailure.latestFinishedAt).toISOString(),
        consecutiveFailures: 0,
        failureWindowCycles: recentCycles.length,
      };
    }
  }

  const staleAfterMs = policy.staleAfterHours * 60 * 60 * 1000;
  if (now - lastSuccessCycle.latestFinishedAt > staleAfterMs) {
    return {
      status: "degraded",
      reason: `Last success is older than ${policy.staleAfterHours}h.`,
      lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
      staleAfterHours: policy.staleAfterHours,
    };
  }

  return {
    status: "healthy",
    lastSuccessAt: new Date(lastSuccessCycle.latestFinishedAt).toISOString(),
  };
}

// =============================================================================
// BLOCKED BOARDS (21 Dec 2026): the gate reads what a run lost, not just what it finished.
//
// Rippling sat at zero for three days with every gate green. The counts were on the row the whole time
// (`per_source_counts.summary.blocked`, `per_source_counts.coverage.blocked`) and nothing read them, so a run that
// fetched nothing from 494 boards and a run that fetched everything looked the same from here. This is the reader.
//
// Three states, kept apart because they mean different things:
//   blocked  - the newest completed cycle lost boards; name them.
//   none     - the newest completed cycle answered, and lost nothing.
//   unknown  - some rows of that cycle carry no blocked count at all (rows written before 1db4a143, or by a writer
//              that never composed a summary). Unknown is never reported as "none": a row that cannot answer the
//              question is not evidence that nothing was lost, and saying so is the whole point of this reading.
// =============================================================================

export interface BlockedBoard {
  name: string;
  type: string;
  reason: string;
}

export interface BlockedBoardsReading {
  status: "blocked" | "none" | "unknown" | "no_data";
  /** Boards the newest completed cycle recorded as turned away. Zero when the reading is `unknown`. */
  count: number;
  boards: BlockedBoard[];
  /** Rows in that cycle that carry no blocked count: they cannot say whether they lost anything. */
  rowsWithoutAnswer: number;
  /** Rows in that cycle that did answer (counted as zero when they had nothing). */
  rowsWithAnswer: number;
  cycleId: string | null;
  /** finished_at of the newest completed row this reading came from. */
  asOf: string | null;
  reason?: string;
  /**
   * Set when the newest completed cycle could not answer - a python shard cycle writes rows with no blocked count - and
   * an older cycle was read instead. Names that cycle, when it finished and how many newer cycles were skipped, so a
   * count can never be mistaken for a fact about the last fire.
   */
  fellBackFrom?: { cycleId: string | null; asOf: string; skippedCycles: number };
}

/**
 * One run's blocked boards, or null when the row carries no blocked count at all.
 *
 * The column first, the JSONB second (21 Dec 2026). `blocked_boards` was added by migration 20261221a and written by
 * scripts/ingest.ts, and nothing read it - the gate still parsed `per_source_counts.summary.blocked` for the count and
 * `per_source_counts.coverage.blocked` for the names. That is why a run with blocked boards but an empty
 * `coverage.blocked` read as "cannot say": the answer was on the row, in a column this function was not looking at.
 *
 * The order matters in both directions. A non-null array wins, including `[]` - an empty array is the run saying it
 * lost none, which is not the same as a row that cannot answer. Null or absent falls through to the JSONB, which is
 * the only source rows written before the migration have, and which stays correct for them.
 */
// =============================================================================
// DEGRADED READS (29 Dec 2026): a board that answered through a fallback did answer, and it is not a board read the
// normal way. Rippling is the case that forced this: ats.rippling.com answers a host-wide Cloudflare challenge to the
// human pages and to the v2 board API alike, so every rippling board is read from api.rippling.com's v1 list instead.
// The boards are live and their rows are real, so this is not a failure and must not read as one; it is also not
// "normal", and until now nothing that reads the run's record could tell the two apart - the only trace was a warning
// line in the middle of the log, which is where a fact goes to be missed.
//
// Same three-state discipline as the blocked reading above: a run that recorded no fallback says `none`, a run that
// cannot answer says `unknown`, and only a run that recorded one says `degraded`. A row written before this field
// existed is `unknown`, never `none`.
// =============================================================================

export interface DegradedRead {
  /** `<source type>: <what it read instead>`, exactly as the ingest recorded it. */
  key: string;
  boards: number;
}

export interface DegradedReadsReading {
  status: "degraded" | "none" | "unknown" | "no_data";
  reads: DegradedRead[];
  boards: number;
  asOf: string | null;
  cycleId: string | null;
}

/** One run's degraded reads, or null when the row carries no answer at all. */
export function degradedReadsOfRun(run: IngestRunSnapshot): { reads: DegradedRead[]; boards: number } | null {
  const coverage = extractRunCoverage(run);
  if (!coverage || typeof coverage !== "object") return null;
  const raw = (coverage as Record<string, any>).degraded_reads;
  if (!raw || typeof raw !== "object") return { reads: [], boards: 0 };
  const reads: DegradedRead[] = Object.entries(raw)
    .map(([key, value]) => ({ key, boards: Number(value) || 0 }))
    .filter((read) => read.boards > 0);
  return { reads, boards: reads.reduce((total, read) => total + read.boards, 0) };
}

/**
 * The newest cycle's degraded reads, summed across its shards.
 *
 * A cycle is a completed row plus its siblings within 90 minutes, the same window the blocked reading uses and for the
 * same reason: `cycle_id` is reused across fires, so grouping by id alone would merge a day of fires.
 */
export function evaluateDegradedReads(runs: readonly IngestRunSnapshot[]): DegradedReadsReading {
  const empty: DegradedReadsReading = { status: "no_data", reads: [], boards: 0, asOf: null, cycleId: null };
  if (!runs || runs.length === 0) return empty;
  const stampOf = (run: IngestRunSnapshot): number =>
    Date.parse(String(run?.finished_at || run?.started_at || "")) || 0;
  const ordered = [...runs].sort((a, b) => stampOf(b) - stampOf(a));
  const newest = ordered[0];
  const newestCoverage = extractRunCoverage(newest);
  const newestStart = stampOf(newest);
  const newestCycle = newestCoverage?.cycle_id ? String(newestCoverage.cycle_id) : null;
  const inCycle = ordered.filter((run) => {
    if (Math.abs(stampOf(run) - newestStart) > 90 * 60 * 1000) return false;
    if (!newestCycle) return run === newest;
    const cov = extractRunCoverage(run);
    return !!cov?.cycle_id && String(cov.cycle_id) === newestCycle;
  });

  const merged = new Map<string, number>();
  let rowsWithAnswer = 0;
  let rowsWithoutAnswer = 0;
  for (const run of inCycle) {
    const reading = degradedReadsOfRun(run);
    if (!reading) {
      rowsWithoutAnswer++;
      continue;
    }
    rowsWithAnswer++;
    for (const read of reading.reads) merged.set(read.key, (merged.get(read.key) ?? 0) + read.boards);
  }
  const reads = [...merged.entries()].map(([key, boards]) => ({ key, boards }));
  const boards = reads.reduce((total, read) => total + read.boards, 0);
  const base = {
    reads,
    boards,
    asOf: new Date(newestStart).toISOString(),
    cycleId: newestCycle,
  };
  if (boards > 0) return { status: "degraded", ...base };
  if (rowsWithAnswer > 0) return { status: "none", ...base };
  // Rows that exist and cannot answer, or no row with a coverage block at all: never reported as "none".
  return { status: rowsWithoutAnswer > 0 ? "unknown" : "no_data", ...base };
}

export function blockedBoardsOfRun(run: IngestRunSnapshot): { count: number; boards: BlockedBoard[] } | null {
  const column = run?.blocked_boards;
  if (Array.isArray(column)) {
    const boards: BlockedBoard[] = column
      .filter((b: any) => b && typeof b === "object")
      .map((b: any) => ({
        name: String(b.name ?? ""),
        type: String(b.type ?? ""),
        reason: String(b.reason ?? b.message ?? ""),
      }));
    return { count: boards.length, boards };
  }

  const psc = run?.per_source_counts;
  if (!psc || typeof psc !== "object") return null;
  const bag = psc as Record<string, any>;
  const summaryBlocked = bag.summary && typeof bag.summary === "object" ? bag.summary.blocked : undefined;
  const coverageBlocked = bag.coverage && typeof bag.coverage === "object" ? bag.coverage.blocked : undefined;
  const named: BlockedBoard[] = Array.isArray(coverageBlocked)
    ? coverageBlocked
        .filter((b: any) => b && typeof b === "object")
        .map((b: any) => ({
          name: String(b.name ?? ""),
          type: String(b.type ?? ""),
          reason: String(b.message ?? b.reason ?? ""),
        }))
    : [];
  if (typeof summaryBlocked !== "number" && !Array.isArray(coverageBlocked)) return null;
  const count = typeof summaryBlocked === "number" ? summaryBlocked : named.length;
  return { count, boards: named };
}

/**
 * What the newest completed cycle lost, read from the run rows the gate already fetched.
 *
 * In-flight rows are skipped: a run still writing has not finished losing anything yet, and counting its partial
 * state would alert on every fire.
 */
export function evaluateBlockedBoards(runs: readonly IngestRunSnapshot[]): BlockedBoardsReading {
  const empty: BlockedBoardsReading = {
    status: "no_data",
    count: 0,
    boards: [],
    rowsWithoutAnswer: 0,
    rowsWithAnswer: 0,
    cycleId: null,
    asOf: null,
  };
  if (!Array.isArray(runs) || runs.length === 0) return empty;

  const finalized = runs.filter((run) => {
    if (isInFlightRun(run)) return false;
    const stamp = Date.parse(String(run?.finished_at || run?.started_at || ""));
    return Number.isFinite(stamp);
  });
  if (finalized.length === 0) return empty;

  const stampOf = (run: IngestRunSnapshot) =>
    Date.parse(String(run?.finished_at || run?.started_at || ""));
  const newest = finalized.reduce((a, b) => (stampOf(b) > stampOf(a) ? b : a));

  // The cycle is a completed row plus its siblings, bounded in time as well as by id.
  //
  // The time bound is not belt-and-braces: `cycle_id` is reused across fires in this table - observed 21 Dec, eleven
  // runs spread over 21 hours all carried `50583093315-1` - so grouping by id alone would sum a day of fires into one
  // reading and report 137 lost boards for a run that lost 32. A fire's shards start within minutes of each other and
  // fires are at least two hours apart, so 90 minutes separates one fire from the next without ever splitting one.
  const CYCLE_WINDOW_MS = 90 * 60 * 1000;
  const cycleRowsFor = (anchor: IngestRunSnapshot): IngestRunSnapshot[] => {
    const anchorCoverage = extractRunCoverage(anchor);
    const anchorCycleId = anchorCoverage?.cycle_id ? String(anchorCoverage.cycle_id) : null;
    const anchorStart = Date.parse(String(anchor?.started_at || anchor?.finished_at || ''));
    return finalized.filter((run) => {
      const runStart = Date.parse(String(run?.started_at || run?.finished_at || ''));
      if (Number.isFinite(anchorStart) && Number.isFinite(runStart) && Math.abs(runStart - anchorStart) > CYCLE_WINDOW_MS) {
        return false;
      }
      if (!anchorCycleId) return run === anchor;
      const cov = extractRunCoverage(run);
      return cov?.cycle_id ? String(cov.cycle_id) === anchorCycleId : false;
    });
  };

  // THE NEWEST CYCLE THAT CAN ANSWER, not simply the newest (21 Dec). A python shard cycle finishes last and writes
  // rows that carry no blocked count, so taking the newest completed row reported "unknown" while a full run twenty
  // minutes earlier held the answer - 27 blocked boards, all rippling. A gate that says "I cannot tell" when the
  // answer exists is worse than one that says nothing, because it looks like it checked.
  const orderedNewestFirst = [...finalized].sort((a, b) => stampOf(b) - stampOf(a));
  let anchor: IngestRunSnapshot = newest;
  let skippedCycles = 0;
  for (const candidate of orderedNewestFirst) {
    const rows = cycleRowsFor(candidate);
    if (rows.some((run) => blockedBoardsOfRun(run))) {
      anchor = candidate;
      break;
    }
    skippedCycles++;
  }
  const chosenCoverage = extractRunCoverage(anchor);
  const cycleId = chosenCoverage?.cycle_id ? String(chosenCoverage.cycle_id) : null;
  const cycleRows = cycleRowsFor(anchor);

  const boards: BlockedBoard[] = [];
  const seen = new Set<string>();
  let count = 0;
  let rowsWithoutAnswer = 0;
  let rowsWithAnswer = 0;
  for (const row of cycleRows) {
    const reading = blockedBoardsOfRun(row);
    if (!reading) {
      rowsWithoutAnswer++;
      continue;
    }
    rowsWithAnswer++;
    count += reading.count;
    for (const board of reading.boards) {
      const key = `${board.type}:${board.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      boards.push(board);
    }
  }

  const asOf = new Date(stampOf(anchor)).toISOString();
  // When the newest completed cycle could not answer, the reading names the one it used instead and how old that is,
  // so "blocked: 27" can never be mistaken for a fact about the last fire.
  const fellBackFrom =
    skippedCycles > 0
      ? {
          cycleId: extractRunCoverage(newest)?.cycle_id ? String(extractRunCoverage(newest)!.cycle_id) : null,
          asOf: new Date(stampOf(newest)).toISOString(),
          skippedCycles,
        }
      : undefined;
  if (count > 0) {
    return { status: "blocked", count, boards, rowsWithoutAnswer, rowsWithAnswer, cycleId, asOf, ...(fellBackFrom ? { fellBackFrom } : {}) };
  }
  if (rowsWithoutAnswer > 0) {
    return {
      status: "unknown",
      count: 0,
      boards,
      rowsWithoutAnswer,
      rowsWithAnswer,
      cycleId,
      asOf,
      reason: `${rowsWithoutAnswer} of ${cycleRows.length} row(s) in the newest completed cycle carry no blocked count`,
      ...(fellBackFrom ? { fellBackFrom } : {}),
    };
  }
  return { status: "none", count: 0, boards, rowsWithoutAnswer, rowsWithAnswer, cycleId, asOf, ...(fellBackFrom ? { fellBackFrom } : {}) };
}

// =============================================================================
// CRON RUN LOGS (21 Dec). Written by every retention job, read by nobody: neither the gate nor the script mentioned
// `cron_run_logs` at all, so a failed cron row did nothing - it did not exit non-zero, it did not name the job, it
// moved nothing. `job_archival` reported `success` with 0 archived on every retention run from 8 Nov to 20 Dec, six
// weeks, while the insert could never have worked; a gate reading failed rows would not have caught that one (it said
// success), but it catches the next failure of that shape, and nothing does today.
//
// Judged per job type, newest row first: a failure that a later run of the same job superseded is reported, not
// re-degraded on every read. Degrading on any failed row in a seven-day window would leave the gate red until the row
// ages out, which is the always-on warning this gate keeps having to unlearn.
// =============================================================================
export interface CronRunRow {
  job_type?: string | null;
  status?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  error_message?: string | null;
}

/**
 * How often each cron job is expected to write a row, from the workflow that calls it (23 Dec). Only job types whose
 * schedule is written down are listed; anything else is reported as cadence-unknown rather than inheriting a number,
 * because a default is how the seven-day window became a hiding place.
 *
 * `.github/workflows/retention-cron.yml:5` - `- cron: '30 19 * * 0'` - weekly, and one fire writes all four rows below.
 * `ingest-cleanup-cron.yml` writes no cron_run_logs row at all, so its daily cadence has nothing to judge here.
 */
export const CRON_JOB_CADENCE_MINUTES: Readonly<Record<string, number>> = {
  retention_purge: 7 * 24 * 60,
  job_archival: 7 * 24 * 60,
  change_history_purge: 7 * 24 * 60,
  reindex_maintenance: 7 * 24 * 60,
};
/** A row may be one fire late and still be current: 1.5 intervals, so a delayed or retried fire is not stale. */
export const CRON_CADENCE_STALENESS_FACTOR = 1.5;

export interface CronRunReading {
  status: "failed" | "ok" | "stale" | "unknown";
  /** The newest row of a job type that is `failed`: the job's current state, not a stale row. */
  failures: { jobType: string; startedAt: string; error?: string }[];
  /** Failed rows a later run of the same job superseded. Reported, never degrading on their own. */
  olderFailures: { jobType: string; startedAt: string }[];
  jobTypesRead: number;
  /** Newest row seen at all, inside the window or not, so "predates the window" can be said with a date. */
  newestAt: string | null;
  /**
   * Job types known to exist whose newest row is older than the window. A job that has not run in the window is not a
   * success: it is a question the window cannot answer, and it says so instead of reading green.
   */
  missingJobTypes: { jobType: string; newestAt: string }[];
  /**
   * The newest row of a job type, of any status, older than that job's own cadence (23 Dec). A weekly job that last ran
   * six days ago is current; a daily job that last ran six days ago has not run. Judged by cadence, never by the
   * seven-day window: inside a seven-day window a dead daily job reads `ok` for a week, which is the silent direction.
   */
  staleJobTypes: { jobType: string; newestAt: string; status: string; cadenceMinutes: number }[];
  /** Job types with no cadence on record: judged by the window, and named so nobody reads that as a cadence. */
  unknownCadenceJobTypes: string[];
  reason?: string;
}

/**
 * Reads cron rows into a verdict. `readError` is the client's error, passed in rather than thrown: an unreadable table
 * must come back as `unknown` with its reason, never as a pass.
 */
export function evaluateCronRuns(
  rows: readonly CronRunRow[] | null | undefined,
  opts: {
    now: string;
    windowStart: string;
    readError?: string | null;
    newestAnywhere?: string | null;
    /** Job types seen anywhere, with the newest row of each: the set the window is expected to cover. */
    knownJobTypes?: readonly { jobType: string; newestAt: string }[];
    /** Overrides for CRON_JOB_CADENCE_MINUTES. A caller that knows a job's real interval says so here rather than
     *  editing the map for one call, and a test can judge a daily job without inventing a daily job type. */
    cadenceMinutes?: Readonly<Record<string, number>>;
  }
): CronRunReading {
  const nowMs = Date.parse(opts.now);
  const startMs = Date.parse(opts.windowStart);
  if (opts.readError) {
    return {
      status: "unknown",
      failures: [],
      olderFailures: [],
      jobTypesRead: 0,
      newestAt: opts.newestAnywhere ?? null,
      missingJobTypes: [],
      staleJobTypes: [],
      unknownCadenceJobTypes: [],
      reason: `cron_run_logs could not be read: ${opts.readError}`,
    };
  }
  const inWindow = (Array.isArray(rows) ? rows : []).filter((row) => {
    const t = Date.parse(String(row?.started_at || ""));
    return Number.isFinite(t) && (!Number.isFinite(startMs) || t >= startMs) && (!Number.isFinite(nowMs) || t <= nowMs);
  });
  if (inWindow.length === 0) {
    const newest = opts.newestAnywhere ?? null;
    return {
      status: "unknown",
      failures: [],
      olderFailures: [],
      jobTypesRead: 0,
      newestAt: newest,
      missingJobTypes: [],
      staleJobTypes: [],
      unknownCadenceJobTypes: [],
      reason: newest
        ? `no cron_run_logs row started inside the window; the newest row anywhere started ${newest}`
        : "no cron_run_logs row in the window and none anywhere: nothing has recorded a cron run",
    };
  }

  const byJob = new Map<string, CronRunRow[]>();
  for (const row of inWindow) {
    const job = String(row?.job_type ?? "").trim();
    if (!job) continue;
    const list = byJob.get(job) ?? [];
    list.push(row);
    byJob.set(job, list);
  }
  const stamp = (row: CronRunRow) => Date.parse(String(row?.started_at || ""));
  const failures: CronRunReading["failures"] = [];
  const olderFailures: CronRunReading["olderFailures"] = [];
  const staleJobTypes: CronRunReading["staleJobTypes"] = [];
  const unknownCadenceJobTypes: string[] = [];
  const cadenceOf = (jobType: string): number | undefined =>
    (opts.cadenceMinutes && opts.cadenceMinutes[jobType]) || CRON_JOB_CADENCE_MINUTES[jobType];
  for (const [jobType, list] of byJob) {
    const ordered = [...list].sort((a, b) => stamp(b) - stamp(a));
    const newest = ordered[0];
    const cadence = cadenceOf(jobType);
    if (!cadence) unknownCadenceJobTypes.push(jobType);
    // Older than its own cadence, whatever the row says: not this job's current state, and not a pass either.
    if (cadence && Number.isFinite(nowMs) && nowMs - stamp(newest) > cadence * CRON_CADENCE_STALENESS_FACTOR * 60_000) {
      staleJobTypes.push({
        jobType,
        newestAt: new Date(stamp(newest)).toISOString(),
        status: String(newest?.status ?? ""),
        cadenceMinutes: cadence,
      });
      for (const row of ordered.slice(1)) {
        if (String(row?.status ?? "") === "failed") olderFailures.push({ jobType, startedAt: new Date(stamp(row)).toISOString() });
      }
      continue;
    }
    if (String(newest?.status ?? "") === "failed") {
      const error = typeof newest?.error_message === "string" && newest.error_message.trim() ? newest.error_message.trim().slice(0, 200) : undefined;
      failures.push({ jobType, startedAt: new Date(stamp(newest)).toISOString(), ...(error ? { error } : {}) });
    }
    for (const row of ordered.slice(1)) {
      if (String(row?.status ?? "") === "failed") {
        olderFailures.push({ jobType, startedAt: new Date(stamp(row)).toISOString() });
      }
    }
  }
  const newestInWindow = inWindow.reduce((a, b) => (stamp(b) > stamp(a) ? b : a));
  // A job that has not run in the window cannot be judged by it. The set comes from the caller's read of the newest row
  // per job type anywhere in the table, not from a hand-maintained list of job names: a list would be a gate that stops
  // covering the job nobody remembered to add to it.
  const missingJobTypes = (opts.knownJobTypes ?? [])
    .filter((known) => !byJob.has(known.jobType))
    .map((known) => ({ jobType: known.jobType, newestAt: known.newestAt }))
    .sort((a, b) => a.jobType.localeCompare(b.jobType));
  const sortedFailures = failures.sort((a, b) => a.jobType.localeCompare(b.jobType));
  if (sortedFailures.length === 0 && missingJobTypes.length > 0) {
    return {
      status: "unknown",
      failures: [],
      olderFailures: olderFailures.sort((a, b) => a.jobType.localeCompare(b.jobType)),
      jobTypesRead: byJob.size,
      newestAt: new Date(stamp(newestInWindow)).toISOString(),
      missingJobTypes,
      staleJobTypes: staleJobTypes.sort((a, b) => a.jobType.localeCompare(b.jobType)),
      unknownCadenceJobTypes: unknownCadenceJobTypes.sort(),
      reason:
        `no row in the window for ${missingJobTypes.map((m) => `${m.jobType} (newest ${m.newestAt})`).join(", ")}` +
        `; ${byJob.size} job type(s) did run`,
    };
  }
  return {
    status: sortedFailures.length > 0 ? "failed" : staleJobTypes.length > 0 ? "stale" : "ok",
    failures: sortedFailures,
    olderFailures: olderFailures.sort((a, b) => a.jobType.localeCompare(b.jobType)),
    jobTypesRead: byJob.size,
    newestAt: new Date(stamp(newestInWindow)).toISOString(),
    missingJobTypes,
    staleJobTypes: staleJobTypes.sort((a, b) => a.jobType.localeCompare(b.jobType)),
    unknownCadenceJobTypes: unknownCadenceJobTypes.sort(),
  };
}

// =============================================================================
// PER-SOURCE FRESHNESS (checklist #46). Separate from evaluateSourceHealth, opt-in via expectedSources.
//
// Evidence shape (scripts/ingest.ts, ingest_runs insert): per_source_counts = { [sourceId]: inserted+updated,
// coverage: {...} }. Every processed source is written, failed ones included (count usually 0), and any
// source failure turns the row status to "warning"/"failed". So:
//   - a source key in a status "success" row is successful evidence, even with a count of 0;
//   - a source key in any other row is ambiguous (0 may be a failure): neither success nor failure;
//   - a row without per-source keys could hide any source: ambiguous for every expected source.
// A row's time is finished_at, else started_at; an unparseable time is ambiguous, never fresh.
// =============================================================================

export interface SourceFreshnessPolicy {
  expectedSources?: string[] | null;
  sourceStaleAfterHours: number;
  /**
   * Which rows can prove a source was visited.
   *
   * "success_only" (the default, kept as the strict mode) counts a source as fresh only from a status "success" row.
   * "success_or_warning" also counts a usable count in a status "warning" row.
   *
   * The 2026-12-16 replay of 50 real rows is why the second mode exists: 41 of them were "warning" because some source
   * in that shard warned, and a row records no per-family status, so under success-only 36 of 37 families read
   * insufficient_evidence at 24h while every family had been visited within 9.9h. The row status is aggregate; a
   * family's key in a warning row proves the family was visited, not that its own fetch was clean. "failed" and
   * "interrupted" rows stay non-evidence in both modes.
   */
  visitEvidence?: "success_only" | "success_or_warning";
}

export interface SourceFreshnessResult {
  status: "not_configured" | "invalid" | "healthy" | "degraded" | "insufficient_evidence";
  referenceTime: string;
  /** The newest row that proved this source was visited. Named for the strict mode it was written for; under
   *  visitEvidence "success_or_warning" it is the newest visit evidence, which may be a warning row. */
  staleSources: Array<{ source: string; lastSuccessAt: string }>;
  neverSeenSources: string[];
  unknownSources: string[];
  insufficientEvidenceSources: string[];
}

const NON_SOURCE_KEYS = new Set(["coverage"]);

function perSourceEntries(run: IngestRunSnapshot): Map<string, unknown> | null {
  const psc = run?.per_source_counts;
  if (!psc || typeof psc !== "object" || Array.isArray(psc)) return null;
  const entries = new Map(Object.entries(psc as Record<string, unknown>).filter(([k]) => !NON_SOURCE_KEYS.has(k)));
  return entries.size > 0 ? entries : null;
}

/**
 * Pure per-source freshness at an explicit referenceTime. A source is stale when its newest successful
 * evidence is MORE than sourceStaleAfterHours old (exactly at the window is still fresh) and no ambiguous
 * row could be newer evidence; neverSeen when no row could contain it; insufficient otherwise.
 * Without expectedSources it returns "not_configured" and judges nothing.
 */
export function evaluateSourceFreshness(
  runs: IngestRunSnapshot[],
  policy: SourceFreshnessPolicy,
  referenceTime: string
): SourceFreshnessResult {
  const empty = { staleSources: [], neverSeenSources: [], unknownSources: [], insufficientEvidenceSources: [] };
  const expected = Array.from(new Set((policy.expectedSources || []).filter((s) => typeof s === "string" && s.trim())));
  if (expected.length === 0) return { status: "not_configured", referenceTime, ...empty };
  const ref = Date.parse(referenceTime);
  if (!Number.isFinite(ref) || !Number.isFinite(policy.sourceStaleAfterHours) || policy.sourceStaleAfterHours <= 0) {
    return { status: "invalid", referenceTime, ...empty };
  }
  const windowMs = policy.sourceStaleAfterHours * 3600_000;

  const lastSuccess = new Map<string, number>();
  const newestAmbiguous = new Map<string, number>(); // Infinity = undated, could be newer than anything
  const seen = new Set<string>();
  let blindRowAt = -Infinity; // newest row with no per-source detail (could hide any source)
  const noteAmbiguous = (s: string, at: number) => newestAmbiguous.set(s, Math.max(newestAmbiguous.get(s) ?? -Infinity, at));

  const referenceNow = Number.isFinite(Date.parse(referenceTime)) ? new Date(referenceTime) : new Date();
  for (const run of Array.isArray(runs) ? runs : []) {
    if (isInFlightRun(run, referenceNow)) continue;
    const parsed = Date.parse(run?.finished_at || run?.started_at || "");
    const at = Number.isFinite(parsed) ? parsed : Infinity;
    const entries = perSourceEntries(run);
    if (!entries) {
      blindRowAt = Math.max(blindRowAt, at);
      continue;
    }
    for (const [source, count] of Array.from(entries)) {
      seen.add(source);
      const validCount = typeof count === "number" && Number.isFinite(count) && count >= 0;
      // A run that needed the watchdog proves no visit (27 Dec 2026): the board it hung on was not read, and calling
      // it visited is the bug in its purest form - the row that says a source was in flight past the deadline would
      // otherwise keep that source fresh for the whole stale window.
      const provesVisit =
        (run.status === "success" || (policy.visitEvidence === "success_or_warning" && run.status === "warning")) &&
        runWatchdogFiring(run) === null;
      if (provesVisit && validCount && Number.isFinite(at) && at <= ref) {
        lastSuccess.set(source, Math.max(lastSuccess.get(source) ?? -Infinity, at));
      } else {
        noteAmbiguous(source, at);
      }
    }
  }

  const staleSources: SourceFreshnessResult["staleSources"] = [];
  const neverSeenSources: string[] = [];
  const insufficientEvidenceSources: string[] = [];
  for (const source of expected) {
    const last = lastSuccess.get(source);
    const ambiguousAt = Math.max(newestAmbiguous.get(source) ?? -Infinity, blindRowAt);
    if (last !== undefined && ref - last <= windowMs) continue; // fresh
    if (last !== undefined && ambiguousAt <= last) {
      staleSources.push({ source, lastSuccessAt: new Date(last).toISOString() });
    } else if (last === undefined && !seen.has(source) && blindRowAt === -Infinity) {
      neverSeenSources.push(source);
    } else {
      insufficientEvidenceSources.push(source);
    }
  }
  const unknownSources = Array.from(seen).filter((s) => !expected.includes(s)).sort();

  const status: SourceFreshnessResult["status"] =
    staleSources.length || neverSeenSources.length ? "degraded" : insufficientEvidenceSources.length ? "insufficient_evidence" : "healthy";
  return { status, referenceTime, staleSources, neverSeenSources, unknownSources, insufficientEvidenceSources };
}


/**
 * A feature a run said it had degraded, and how many runs in the window said so (29 Dec 2026).
 *
 * Why this exists: `recordDegradation` in scripts/ingest.ts puts a failure in a map, prints a log line, and then the
 * run row is written with `error = 'degraded: <feature>: <reason>'` and `status = 'warning'`. The workflow still
 * concludes green, because nothing about a degradation sets the exit code, and freshness counts a warning row as a
 * visit. So a repair that had stopped working was reported in the one place nothing read. Measured 28-29 Dec 2026: the
 * category fill read failed with "upstream request timeout" on three of five consecutive ingest runs and every gate
 * stayed green.
 */
export interface DegradedFeatureReading {
  feature: string;
  /** Completed runs in the window whose row carried this feature. */
  runs: number;
  /** The newest run that named it. */
  newestAt: string | null;
  /** That run's reason for this feature. */
  reason: string;
}

export interface DegradedRunsReading {
  /** present: at least one completed run degraded. none: they answered and none did. unknown: nothing to read. */
  status: "present" | "none" | "unknown";
  runsExamined: number;
  runsWithDegradation: number;
  features: DegradedFeatureReading[];
  reason?: string;
}

const DEGRADED_ERROR_PREFIX = "degraded:";

/**
 * Read the degraded notes out of a run's `error` column.
 *
 * The ingest composes them as `degraded: <feature>: <reason>; <feature>: <reason>` and then appends any other note it
 * was given with the same separator - so a part with no colon is somebody else's note, not a degradation. A reason may
 * itself contain a colon; only the first one separates the feature from it.
 */
export function parseDegradedNotes(error: string | null | undefined): Array<{ feature: string; reason: string }> {
  const text = typeof error === "string" ? error.trim() : "";
  if (!text.toLowerCase().startsWith(DEGRADED_ERROR_PREFIX)) return [];
  const body = text.slice(DEGRADED_ERROR_PREFIX.length).trim();
  if (!body) return [];
  const notes: Array<{ feature: string; reason: string }> = [];
  for (const part of body.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const at = trimmed.indexOf(":");
    if (at <= 0) continue;
    const feature = trimmed.slice(0, at).trim();
    if (!feature) continue;
    notes.push({ feature, reason: trimmed.slice(at + 1).trim() });
  }
  return notes;
}

const degradedStamp = (at: string | null): number => {
  const parsed = Date.parse(String(at || ""));
  return Number.isFinite(parsed) ? parsed : -Infinity;
};

/**
 * Which features the window's completed runs reported as degraded.
 *
 * The whole window, not the newest cycle: a repair that fails every other run is exactly the shape being looked for,
 * and a clean cycle in between must not hide it.
 */
export function evaluateDegradedRuns(runs: readonly IngestRunSnapshot[]): DegradedRunsReading {
  const list = Array.isArray(runs) ? runs.filter((r) => r && typeof r === "object") : [];
  const completed = list.filter((r) => !(r.status === "running" && !r.finished_at));
  if (completed.length === 0) {
    return { status: "unknown", runsExamined: 0, runsWithDegradation: 0, features: [], reason: "no completed ingest run in the window" };
  }
  const byFeature = new Map<string, DegradedFeatureReading>();
  let runsWithDegradation = 0;
  for (const run of completed) {
    const notes = parseDegradedNotes(run.error);
    if (notes.length === 0) continue;
    runsWithDegradation += 1;
    const at = typeof run.finished_at === "string" ? run.finished_at : typeof run.started_at === "string" ? run.started_at : null;
    for (const note of notes) {
      const seen = byFeature.get(note.feature);
      if (!seen) {
        byFeature.set(note.feature, { feature: note.feature, runs: 1, newestAt: at, reason: note.reason });
        continue;
      }
      seen.runs += 1;
      if (degradedStamp(at) >= degradedStamp(seen.newestAt)) {
        seen.newestAt = at;
        seen.reason = note.reason || seen.reason;
      }
    }
  }
  const features = [...byFeature.values()].sort((a, b) => b.runs - a.runs || a.feature.localeCompare(b.feature));
  if (features.length === 0) {
    return { status: "none", runsExamined: completed.length, runsWithDegradation: 0, features: [] };
  }
  return { status: "present", runsExamined: completed.length, runsWithDegradation, features };
}
