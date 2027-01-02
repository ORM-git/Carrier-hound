/** Scheduled source-health gate: service-role read of recent ingest_runs.
 * Exit 1 on degraded evidence, 2 on missing/unavailable evidence; never 0 silently. Alert delivery/paging is
 * intentionally outside this script.
 *
 * 2026-12-12: an amber "incomplete" verdict (cycles that did not finish, no shard that failed) used to fall into
 * the catch-all `status !== "healthy"` branch below, attempt an unavailable alert and exit 2, so the cron job went
 * red while the classifier was saying nothing had failed. The exit code is now decided by decideSourceHealthGate,
 * which is unit-tested for exactly that combination: incomplete with judged freshness exits 0 and attempts no alert.
 */
import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as path from "path";
import {
  annotationLine,
  deadTargetAnnotations,
  findDeadEnabledTargets,
  findNewDeadTargets,
  staleBaselineEntries,
  type DeadTarget,
} from "./lib/dead-targets";
import { deadFromProbe, probeTargets } from "./lib/dead-target-probe";
import { dispatchAppsScriptMail } from "../src/lib/early-access/gmail";
import { sendSourceHealthAlert, type SourceHealthAlertKind } from "../src/lib/observability/sourceHealthEmail";
import { FAILED_READ_REASONS } from "../src/lib/ingestion/fetchEvidence";
import { workdayYieldWarnings, evaluateBlockedBoards, evaluateCronRuns, evaluateDegradedReads, evaluateDegradedRuns, evaluateSourceFreshness, evaluateSourceHealth, evaluateSuccessGaps, evaluateWatchdogRuns } from "../src/lib/observability/sourceHealth";
import { fetchIngestRunsInWindow } from "../src/lib/observability/sourceHealthRuns";
import { aggregateRunsByFamily } from "../src/lib/observability/sourceFamilyAggregation";
import { partitionRunningRows, STALE_RUN_MINUTES } from "../src/lib/observability/staleRun";
import { evaluateRadarFreshness } from "../src/lib/observability/radarFreshness";
import { decideSourceHealthGate, annotationError, classifySourceHealthRed } from "../src/lib/observability/sourceHealthGate";

const MAX_FAILURES_IN_WINDOW = 1;
const STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_STALE_HOURS) || 12; // GitHub delivers only 2-3 of the 6 daily 4h ingest slots; healthy gaps reached 11.3h (week of 2026-11-15), so 8h false-alarmed.
// Row 46: the production gate must have a verified comma-separated list of exact writer keys.
// An empty list cannot turn a run green: the gate reports missing freshness configuration.
const EXPECTED_SOURCES = (process.env.SOURCE_HEALTH_EXPECTED_SOURCES || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const SOURCE_STALE_AFTER_HOURS = Number(process.env.SOURCE_HEALTH_SOURCE_STALE_HOURS) || 24;
// Row 46 / 12 Dec: the stale-success rule above answers "how old is the newest success right now", and this gate runs
// once a day, so it can only sample a gap rather than see it - a 23h outage that opens at 05:00 and closes at 04:00
// reads healthy at 04:30. The largest completed-cycle gap in the window is the same single query and catches exactly
// that. 8h is set from the observed distribution, not from the intended cadence: success-to-success over 4-12 Dec had
// a 1.33h median, and four of those eight days carried a gap over 11h (worst 22.9h), so anything near the median would
// fire constantly and anything above 12h would miss the outages that actually happened. */
const MAX_SUCCESS_GAP_HOURS = Number(process.env.SOURCE_HEALTH_MAX_GAP_HOURS) || 8;
// The last five successful refreshes before #1937 were workflow_dispatch runs, spaced 3.82-4.20h apart
// by dispatch time. The last scheduled attempt (11 Dec) failed. The */10 refresh cron landed on main
// around 17:50 UTC on 12 Dec; the observed cadence may change. The 6h threshold allows a missed refresh
// against that observed cadence. It is lag versus the newest completed ingest, not wall-clock payload age.
// This gate samples once daily at 04:30 UTC (source-health-cron.yml: 30 4 * * *), not on every refresh. That line is
// the intent, not the behaviour: GitHub's scheduler drifts on a busy repository and the drift is measured, so nobody
// should re-derive it later or read a stale red as a fresh one. 15 Dec nominal 04:30Z produced run #35 at
// 2026-12-16T00:39:45Z, about 20h late; 16 Dec nominal produced run #37 at 2026-12-16T15:34:56Z, about 11h late; on
// 17 Dec the nominal fire had produced no run at all by 06:32Z. Detection latency is therefore up to about a day from
// the schedule, and the runs that actually judge the gate are dispatches. Fix the cadence by dispatching, not by
// editing the cron expression: the expression is not what is failing.
const MAX_RADAR_LAG_HOURS = Number(process.env.SOURCE_HEALTH_MAX_RADAR_LAG_HOURS) || 6;
const RADAR_URL = process.env.SOURCE_HEALTH_RADAR_URL || "https://careermonke.com/api/radar";

/** header.dataAsOf from the live payload, or null when the site cannot be read. Never throws. */
async function readRadarDataAsOf(): Promise<string | null> {
  try {
    const res = await fetch(`${RADAR_URL}${RADAR_URL.includes("?") ? "&" : "?"}_cb=${Date.now()}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body: any = await res.json();
    const v = body?.header?.dataAsOf;
    return typeof v === "string" && v.trim() ? v : null;
  } catch {
    return null;
  }
}

// Row 46: the failing run also emails the owner (SOURCE_HEALTH_ALERT_EMAIL, else EARLY_ACCESS_NOTIFY_EMAIL) through the
// existing Apps Script mail route. Exit codes are unchanged. Not configured = a notice, never a crash.
//
// Corrected 29 Dec 2026: this comment used to say the step "passes neither variable, so ... the call is an attempt that
// ends in a notice, not a delivered email". That stopped being true when source-health-cron.yml gained the env block -
// the step passes APPS_SCRIPT_MAIL_URL, APPS_SCRIPT_MAIL_SECRET and SOURCE_HEALTH_ALERT_EMAIL, so the alert is live,
// and the comment was telling a reader the opposite of the truth about the only alert this workflow sends.
//
// What is true: the alert is attempted on every failing run, and the reply is the mail route's word for it. `sent`
// means the route accepted the send (or answered "already", which is its dedupe saying this exact alert was delivered
// before). Whether it then arrived in an inbox is not something this script can see - it has the route's answer and
// nothing else - so it does not claim it. A notice is printed when the variables are missing or the dispatch fails,
// which is the one case the reader of a red run needs to be told about.
async function emailAlert(kind: SourceHealthAlertKind, summary: string): Promise<void> {
  const runUrl = process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : undefined;
  const r = await sendSourceHealthAlert({ kind, summary, runUrl, at: new Date().toISOString() }, process.env, dispatchAppsScriptMail);
  if (r.reason === "sent") console.log("[SOURCE-HEALTH] alert email sent.");
  else console.log(`::notice::source-health alert email not sent (${r.reason}); set APPS_SCRIPT_MAIL_URL, APPS_SCRIPT_MAIL_SECRET and SOURCE_HEALTH_ALERT_EMAIL.`);
}

/**
 * Issues-doc row 35: an enabled target whose fetches keep failing.
 *
 * Evidence is already collected: job_fetch_evidence records one row per board fetch, and a failed
 * fetch lands as completeness_reason = "page_error" or "page_rate_limited" (the Python lane records a
 * measured 429 under its own reason from 26 Dec). Both are a failed read and both count here: a board
 * refused by the provider is not alive, and reading only "page_error" would have let every
 * rate-limited board fall through to the liveness branch on the day the reason was introduced.
 * A board that failed at least twice in the
 * window AND produced no successful fetch at all is a candidate. The second half matters: one bad
 * minute on a healthy board must not page anyone.
 *
 * Being a candidate is not being dead. The evidence row carries no HTTP code, so a 404 and a 60s
 * per-board timeout look identical in it; 141 SmartRecruiters boards sat in exactly that state
 * while their APIs answered 200. So each candidate is probed once against the provider's own list
 * endpoint, and only a 404 or 410 fails the gate.
 */
// 7 days, not 24 hours: a board is attempted about once a day, so a 24-hour window can never see two
// attempts, let alone a 100%-failing record. See DEAD_TARGET_MIN_ATTEMPTS.
const DEAD_TARGET_WINDOW_HOURS = 7 * 24;
const EVIDENCE_PAGE_SIZE = 1000;
const EVIDENCE_MAX_ROWS = 200_000;

type EvidenceRow = { id: string; source: string; board: string; completeness_reason: string | null; created_at: string };

/**
 * Reads the whole evidence window, page by page, in a stable order.
 *
 * A single `.limit(1000)` is not a window: the known-failing boards alone write about that many
 * failure rows a day, so an unordered capped query returns an arbitrary subset and a board that
 * died this morning can fall outside it on every run. PostgREST has aggregates disabled here, so
 * the counts are built in memory from a complete read.
 *
 * Paging is a keyset on `id`, not an offset: ordering by the primary key is index-backed, while an
 * ORDER BY created_at over the window sorts every matching row and was measured hitting the
 * statement timeout on this table. If the window is larger than the cap the read throws instead of
 * quietly returning part of it.
 */
async function readEvidenceWindow(
  client: ReturnType<typeof createClient>,
  since: string,
  kind: "failures" | "successes",
  boards?: string[]
): Promise<EvidenceRow[]> {
  const rows: EvidenceRow[] = [];
  let lastId: string | null = null;
  for (;;) {
    let query = client
      .from("job_fetch_evidence")
      .select("id,source,board,completeness_reason,created_at")
      .gte("created_at", since)
      .order("id", { ascending: true })
      .limit(EVIDENCE_PAGE_SIZE);
    query = kind === "failures"
      ? query.in("completeness_reason", [...FAILED_READ_REASONS])
      : query.not("completeness_reason", "in", `(${[...FAILED_READ_REASONS].join(",")})`);
    if (boards && boards.length) query = query.in("board", boards);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) throw new Error(`job_fetch_evidence query failed: ${error.message}`);
    const page = (data ?? []) as EvidenceRow[];
    rows.push(...page);
    if (page.length < EVIDENCE_PAGE_SIZE) return rows;
    if (rows.length >= EVIDENCE_MAX_ROWS) {
      throw new Error(
        `job_fetch_evidence window exceeded ${EVIDENCE_MAX_ROWS} rows; refusing to judge dead targets from a partial read`
      );
    }
    lastId = page[page.length - 1].id;
  }
}

type DeadTargetScan = {
  dead: DeadTarget[];
  probed: { failing: number; known: number; probed: number; dead: number; alive: number; blocked: number; unknown: number; couldNotLook: number };
  candidates: DeadTarget[];
  /** False when the window held no fetch evidence at all: then nothing can be called recovered. */
  evidence: boolean;
};

async function findDeadTargets(client: any, knownDead: string[]): Promise<DeadTargetScan> {
  // `any` on purpose: main's `createClient(url, key)` infers SupabaseClient<any, "public", "public", any, any>, which is
  // not assignable to ReturnType<typeof createClient> (that resolves the database type to unknown). readEvidenceWindow
  // below already takes the client loosely for the same reason.
  const since = new Date(Date.now() - DEAD_TARGET_WINDOW_HOURS * 60 * 60 * 1000).toISOString();
  const failures = await readEvidenceWindow(client, since, "failures");

  const targets = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "scripts/config/companies-scheduled.json"), "utf8")
  );
  const candidates = findDeadEnabledTargets(failures, targets);
  const empty: DeadTargetScan = {
    dead: [],
    probed: { failing: 0, known: 0, probed: 0, dead: 0, alive: 0, blocked: 0, unknown: 0, couldNotLook: 0 },
    candidates: [],
    evidence: failures.length > 0,
  };
  if (candidates.length === 0) return empty;

  // A board with even one non-error fetch in the window is alive, whatever else it did. The read is
  // narrowed to the candidate boards so it stays one page on a normal day.
  const boards = Array.from(new Set(candidates.map((c) => c.board)));
  const successes = await readEvidenceWindow(client, since, "successes", boards);
  const aliveKeys = new Set(successes.map((r) => `${String(r.source).toLowerCase()}:${String(r.board).toLowerCase()}`));
  const failing = candidates.filter((c) => !aliveKeys.has(`${c.source.toLowerCase()}:${c.board.toLowerCase()}`));
  if (failing.length === 0) return { ...empty, candidates };

  // Probe only the targets that are not already in the baseline. The baseline is the debt that was
  // accepted when the guard landed; the gate exists to catch a target that died after it. That also
  // keeps the probe bounded by construction: on a quiet day it makes no requests at all, and the
  // scheduled job's five-minute budget is never at risk from a long list of known failures.
  const toProbe = findNewDeadTargets(failing, knownDead);
  const knownFailing = failing.length - toProbe.length;

  // Only a gone board is dead. A timeout, a 5xx, a 429 or no answer at all is not evidence of
  // death, and calling a slow board dead is worse than no guard: it pages about a working source.
  const probed = await probeTargets(toProbe.map((c) => ({ id: c.id, type: c.source, target: c.board })));
  // "Could not look" is its own count (21 Dec). 60 of 62 new targets were reported as "unknown or unprobed" because their
  // type has no probe endpoint - the probe never asked, so the line read as 62 problems when two were real. A gate that
  // reports what it did not look at in the same breath as what it found teaches its reader to skip both.
  const counts = { failing: failing.length, known: knownFailing, probed: toProbe.length, dead: 0, alive: 0, blocked: 0, unknown: 0, couldNotLook: 0 };
  for (const r of probed) {
    if (r.outcome === "unknown" && r.url === null) counts.couldNotLook += 1;
    else counts[r.outcome] += 1;
  }
  const unprobeableTypes = Array.from(
    new Set(probed.filter((r) => r.outcome === "unknown" && r.url === null).map((r) => String(r.subject.type).toLowerCase()))
  ).sort();
  console.log(
    `[DEAD-TARGETS] ${counts.failing} failing enabled target(s): ${counts.known} already in the baseline (not probed), ` +
      `${counts.probed} new. Of the new: ${counts.dead} gone (404/410) - the only thing that fails this gate - ` +
      `${counts.alive} answered, ${counts.blocked} blocked by a challenge (403/429), ` +
      `${counts.unknown} tried and inconclusive, ${counts.couldNotLook} could not be looked at` +
      (unprobeableTypes.length ? ` (no probe endpoint for ${unprobeableTypes.join(", ")})` : "") +
      `.`
  );
  // Keep unknown targets visible without calling them dead. Use only registry IDs and probe metadata,
  // never response bodies. An ID lets an operator check the real adapter endpoint before retiring a target.
  for (const r of probed) {
    if (r.outcome === "blocked") {
      // A challenge is not a death sentence and not a clean bill of health. Named separately so the Rippling 403s stop
      // reading as "new failures" beside the blocked-boards gate, which already reports the same fact.
      console.log(`[DEAD-TARGET-BLOCKED] ${JSON.stringify({ id: r.subject.id, result: r.status === null ? "no_http_status" : `http_${r.status}` })}`);
      continue;
    }
    if (r.outcome !== "unknown") continue;
    const result = r.url === null ? "no_probe_endpoint" : r.status === null ? "no_http_status" : `http_${r.status}`;
    console.log(`[DEAD-TARGET-UNKNOWN] ${JSON.stringify({ id: r.subject.id, result })}`);
  }
  const deadIds = new Set(deadFromProbe(probed).map((s) => s.id));
  return { dead: toProbe.filter((c) => deadIds.has(c.id)), probed: counts, candidates, evidence: true };
}

/** The set that was already dead when the guard landed; only targets outside it fail the gate. */
function readDeadTargetBaseline(): string[] {
  const p = path.join(process.cwd(), "scripts/config/dead-targets-baseline.json");
  if (!fs.existsSync(p)) return [];
  const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  return Array.isArray(parsed?.known_dead) ? parsed.known_dead : [];
}

// Job types retired from the code. A record for one of these can never appear again, so treating one as "missing"
// turns the gate red for something nobody can fix. Each entry names the commit that deleted its writer, and the filter
// in main() says why it is filtered rather than merely removed from a list.
const RETIRED_JOB_TYPES = new Set<string>(["daily_job_scan_and_digest"]);

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Supabase service-role env is required.");

  const client = createClient(url, key);
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  // The whole window, not the newest page of it. `.limit(50)` here was a sample: on 20 Dec the window held 153 and 159
  // runs and the newest 50 reached back only ~2.3 days, so a family whose last write sat at rank 62 was reported as
  // never seen while its own 48-hour rule said it was inside the window. See sourceHealthRuns.ts for the read.
  const data = await fetchIngestRunsInWindow(client, since);

  // The cron jobs write their own outcome and nothing read it (21 Dec): a failed retention run did nothing at all - no
  // exit code, no job name, no alert. Read in the same window, and read the client's error rather than throwing it:
  // an unreadable table has to come back as `unknown` with its reason, never as a pass.
  const cronRead = await client
    .from("cron_run_logs")
    .select("job_type,status,started_at,completed_at,error_message")
    .gte("started_at", since)
    .order("started_at", { ascending: false })
    .limit(500);
  // One row anywhere, so "predates the window" can be said with a date instead of a shrug. Sparse table: a handful of
  // rows per fire, so 500 in a seven-day window is the whole window, not a sample.
  // The newest rows anywhere, so "this job has not run in the window" can be said with a date. Sparse table: four jobs
  // per fire, so 200 rows reach back several weeks.
  const cronRecent = await client
    .from("cron_run_logs")
    .select("job_type,started_at")
    .order("started_at", { ascending: false })
    .limit(200);
  const knownJobTypes = new Map<string, string>();
  for (const row of (cronRecent.data ?? []) as any[]) {
    const job = String(row?.job_type ?? "").trim();
    const at = String(row?.started_at ?? "");
    if (!job || !at) continue;
    // A job type no code path writes any more can never produce another record, so listing it as "missing" turns the
    // gate red for something nobody can fix. `daily_job_scan_and_digest` is the one such type: its writer was the
    // legacy digest cron deleted in commit 25a2b1771 (16 Nov 2026), while the workflow that calls the digest still
    // runs daily and still succeeds - it simply stopped recording. Its last row is 15 Nov, the day before the
    // deletion. If a future change deletes another writer, add its job type above in the same change, with its commit.
    if (RETIRED_JOB_TYPES.has(job)) continue;
    if (!knownJobTypes.has(job)) knownJobTypes.set(job, at);
  }
  const cronRuns = evaluateCronRuns(cronRead.data as any, {
    now: new Date().toISOString(),
    windowStart: since,
    readError: cronRead.error ? String(cronRead.error.message ?? cronRead.error) : null,
    newestAnywhere: knownJobTypes.size
      ? [...knownJobTypes.values()].sort().slice(-1)[0]
      : null,
    knownJobTypes: [...knownJobTypes.entries()].map(([jobType, newestAt]) => ({ jobType, newestAt })),
  });

  // A run that is in flight has finished_at null, so the window above (which filters on finished_at) cannot see it: an
  // empty window during a run would read as "no data" when the truth is "the run is happening". Ask for in-flight rows
  // directly and let that be the verdict when nothing has completed yet.
  const { data: inFlightRows } = await client
    .from("ingest_runs")
    .select("started_at,status,finished_at")
    .eq("status", "running")
    .order("started_at", { ascending: false })
    .limit(5);
  // A `running` row older than the job timeout is a row a dead process left open, not a run in progress (21 Dec). The
  // same module answers the backfill gate, so the two readers cannot drift apart.
  const { live: inFlight, stale: staleRunning } = partitionRunningRows((inFlightRows ?? []) as any[], new Date());
  if (staleRunning.length > 0) {
    console.log(
      `[STALE-RUNNING] ${staleRunning.length} row(s) say running but started before the ${STALE_RUN_MINUTES}-minute bound; ` +
        `not counted as in flight: ${staleRunning.map((r: any) => String(r.started_at)).join(", ")}`
    );
  }

  const nowIso = new Date().toISOString();
  const result =
    (data ?? []).length === 0 && inFlight.length > 0
      ? {
          status: "in_progress" as const,
          reason: `No completed ingest run in the window; ${inFlight.length} run(s) still in flight, newest started ${inFlight[0].started_at}.`,
        }
      : evaluateSourceHealth(data ?? [], { maxFailuresInWindow: MAX_FAILURES_IN_WINDOW, staleAfterHours: STALE_AFTER_HOURS }, nowIso);
  // The expected list names families, and per_source_counts is keyed by board, so the rows are rewritten to family
  // totals before the evaluator sees them. Keys that match no configured family are reported, never guessed in.
  const familyRuns = aggregateRunsByFamily(data ?? [], EXPECTED_SOURCES);
  const freshness = evaluateSourceFreshness(
    familyRuns.runs,
    {
      expectedSources: EXPECTED_SOURCES,
      sourceStaleAfterHours: SOURCE_STALE_AFTER_HOURS,
      // A warning row proves the family was visited; it does not prove its fetch was clean. See the policy's comment:
      // success-only left 36 of 37 real families unjudgeable on 2026-12-16 because a row's status is aggregate.
      visitEvidence: "success_or_warning" as const,
    },
    nowIso
  );
  const successGaps = evaluateSuccessGaps(data ?? [], { maxGapHours: MAX_SUCCESS_GAP_HOURS }, nowIso);
  // The radar is a separate failure: ingest can be perfectly healthy while the globe serves an old number.
  const newestCompleted = (data ?? [])
    .map((r: any) => (r?.status === "success" || r?.status === "warning" ? r?.finished_at : null))
    .filter((v: any) => typeof v === "string")
    .sort()
    .pop();
  // What the newest completed cycle lost to bot challenges. The count has been on the row since 1db4a143 and nothing
  // read it, which is how 494 Rippling boards stayed at zero through three green gates (21 Dec).
  const blockedBoards = evaluateBlockedBoards(data ?? []);
  const workdayWarnings = workdayYieldWarnings(data ?? [], nowIso);
  for (const message of workdayWarnings) console.log(`::warning::${message}`);
  // Boards a run read through a fallback rather than from their own board API (29 Dec 2026). Reported, never judged:
  // a board read from a fallback answered, so it is not a failure and it does not move the verdict. It is also not a
  // normal read, and until this line existed the only trace was a warning in the middle of the ingest log.
  const degradedReads = evaluateDegradedReads(data ?? []);
  // A run that needed the watchdog is not a clean visit (27 Dec 2026). Read beside blocked boards for the same reason:
  // the fact was on the row and nothing looked at it, so a hung board was silent.
  const watchdog = evaluateWatchdogRuns(data ?? []);
  // A run that degraded still concludes green (29 Dec 2026). Read beside the watchdog for the same reason it exists:
  // the fact was on the row and nothing looked at it. Reported as a warning, never as a gate failure.
  const degradedRuns = evaluateDegradedRuns(data ?? []);
  const radarFreshness = evaluateRadarFreshness({
    payloadDataAsOf: await readRadarDataAsOf(),
    newestIngestFinishedAt: newestCompleted ?? null,
    now: nowIso,
    maxLagHours: MAX_RADAR_LAG_HOURS,
  });
  // The record first: the verdict, its reason, the freshness judgement and the largest gap, in one machine-readable line.
  console.log(
    JSON.stringify({
      ...result,
      freshness,
      expectedSourceCount: EXPECTED_SOURCES.length,
      unknownSourceKeys: familyRuns.unknownKeys.slice(0, 20),
      unknownSourceKeyCount: familyRuns.unknownKeys.length,
      successGaps,
      radarFreshness,
      blockedBoards,
      workdayWarnings,
      degradedReads,
      cronRuns,
      watchdog,
      degradedRuns,
    })
  );

  // Its own annotation, next to the blocked-board one and for the same reason: a fact that only exists inside a JSON
  // blob on a green run is a fact nobody reads. Reported, never judged - it does not enter the gate decision.
  if (degradedReads.status === "degraded") {
    console.log(
      `[DEGRADED-READS] ${degradedReads.boards} board(s) read through a fallback - ` +
        degradedReads.reads.map((r) => `${r.key} (${r.boards})`).join("; ")
    );
  } else if (degradedReads.status === "unknown") {
    console.log("[DEGRADED-READS] cannot say: the newest cycle's rows carry no degraded-read count");
  }

  const decision = decideSourceHealthGate({
    health: result,
    freshness,
    expectedSourceCount: EXPECTED_SOURCES.length,
    successGaps,
    radarFreshness,
    blockedBoards,
    cronRuns,
    watchdog,
    degradedRuns,
  });
  // A gap is not a failure. Cycles that ran out of time with no failed shard are reported as amber and the job
  // passes; a run of gaps that outlives staleAfterHours has already escalated to degraded, which exits 1 above.
  if (decision.notice) console.log(`::notice::${decision.notice}`);
  // A refusal is a warning: it shows in the annotations and the run summary, and it fails nothing. Agent decision,
  // 28 Dec 2026 - the pipeline had failed fifteen consecutive runs (19-27 Dec) on this and on the dead-target exit
  // below, and a gate that is permanently red cannot be told from a broken one.
  for (const w of decision.warnings ?? []) console.log(`::warning::${w}`);
  // As an annotation, not a plain stderr line: the run page has to be able to say why it is red.
  if (decision.error) console.error(annotationError(decision.error));
  if (decision.alert) await emailAlert(decision.alert.kind, decision.alert.summary);
  if (decision.message) console.log(decision.message);
  // The dead-target gate is additional, never a replacement, and it is no longer conditional on a pass.
  //
  // It used to run only inside `if (decision.exitCode === 0)`, so any unrelated failure switched it off for the whole
  // run. Measured on 26 Dec 2026: the source-health job had failed every day since 20 Dec on `reindex_maintenance`
  // cancelling at the 15s statement timeout, and the run of 11:13Z that day printed no `[DEAD-TARGETS]` line at all -
  // the gate never ran, the seven-day evidence read never happened, and 27 boards that fail every attempt went
  // unreported. A gate silenced by a failure it does not own is the same defect as a gate that cannot fire.
  //
  // What it must not do is change the verdict. The exit code stays the one the health gate decided - an unavailable
  // window is still 2 and a degraded one is still 1 - and a newly failing target still fails a run that would
  // otherwise have passed. Its own failure to read evidence is a warning, never a verdict.
  let deadTargetAlert = false;
  // The names the gate failed on, kept for the one line that says what kind of red this is.
  let deadTargetQueue: string[] = [];
  try {
    const knownDead = readDeadTargetBaseline();
    const scan = await findDeadTargets(client, knownDead);
    const dead = scan.dead;
    const newDead = findNewDeadTargets(dead, knownDead);
    // A baseline entry is stale only when the window actually held fetch evidence: with no evidence at all nothing
    // can be called recovered, and every baseline entry would read as stale on a quiet window.
    const stale = scan.evidence ? staleBaselineEntries(knownDead, scan.candidates) : [];
    if (dead.length) {
      console.log(`[DEAD-TARGETS] ${dead.length} enabled target(s) whose board is gone, ${knownDead.length} baseline entries.`);
      // The names, one annotation per target, so they are readable from the run object rather than only from a log
      // nobody on the other side can open. This changes how the reason is reported, not what fails the gate.
      for (const annotation of deadTargetAnnotations(dead, newDead)) console.log(annotationLine(annotation));
    }
    if (stale.length) {
      // A notice, not a failure: a clean run exits 0 on main and that contract is pinned by
      // src/lib/__tests__/checkSourceHealthExit.test.ts ("a clean run exits 0 with no notice"). While the baseline
      // still holds entries, a run in which none of them failed would otherwise go red every cycle and the gate would
      // stop meaning anything. The line names what to prune; the pruning is a human step.
      // The names go to the step summary and to a file, not into the annotation. GitHub caps an annotation message at
      // 4096 characters, and on 17 Dec the 161-name list was cut off mid-id at exactly that limit, so the run knew what
      // to prune and could not say it. The annotation keeps the count and points at both places that hold the list.
      const staleFile = path.join("reports", "source-health-stale-baseline.txt");
      fs.mkdirSync(path.dirname(staleFile), { recursive: true });
      fs.writeFileSync(staleFile, `${stale.join("\n")}\n`);
      const staleSummary =
        `### Dead-target baseline: ${stale.length} stale entr${stale.length === 1 ? "y" : "ies"}\n\n` +
        "These baseline entries are not failing in this window. Remove them from " +
        "`scripts/config/dead-targets-baseline.json` once the board is really alive: a stale entry silences that " +
        "board if it breaks again.\n\n" +
        stale.map((id) => `- \`${id}\``).join("\n") +
        "\n";
      if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, staleSummary);
      console.log(
        `::notice::[DEAD-TARGET-BASELINE] ${stale.length} baseline entr${stale.length === 1 ? "y is" : "ies are"} not failing in this window. ` +
          `The full list is in the run summary and ${staleFile}; a stale entry silences that board if it breaks again.`
      );
    }
    if (newDead.length) {
      const list = newDead.map((d) => `${d.id} (${d.failures} failed attempts, last ${d.lastFailureAt})`).join("; ");
      console.error(`[DEAD-TARGET-ALERT] enabled targets that failed on every attempt: ${list}`);
      // The finding decides the exit code, never the delivery. Set before the send, and the send gets its own catch:
      // an alert that cannot be delivered is still an alert, and a run that found a dead board must not exit 0 because
      // the mail failed. Ordering it after the await put the flag in the hands of the mail route.
      deadTargetAlert = true;
      deadTargetQueue = newDead.map((d) => d.id);
      try {
        await emailAlert("degraded", `targets that failed on every attempt and are still enabled: ${newDead.map((d) => d.id).join(", ")}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`::warning::[DEAD-TARGET-ALERT-UNDELIVERED] ${message}`);
      }
    }
  } catch (error) {
    // A gate that cannot read its evidence must not turn a green run red, and must not overwrite a verdict that was
    // already made. It says so and the run carries on to the exit code the health gate chose.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`::warning::[DEAD-TARGETS-UNAVAILABLE] ${message}`);
  }
  // A dead target is a retirement queue, not a sweep failure (agent decision, 28 Dec 2026): it is named, counted and reported,
  // and it no longer fails the run on its own. Before this, any run that found one dead board was red by design, so red
  // carried no information - which is how the pipeline stayed red for eight days with nobody able to say whether the
  // sweep itself still worked. The gate's own verdict is now the only thing that sets the exit code.
  const exitCode = decision.exitCode;
  // The run has to say what kind of red it is, in the run object, without a human reading the log (owner, 27 Dec): a
  // red with named targets is a work queue, a red with none is a fault. A notice, never a verdict - the exit code above
  // is the one the gate decided, and this only names it.
  const red = classifySourceHealthRed({ exitCode, gateError: decision.error, deadTargetIds: deadTargetQueue });
  if (red.line) console.log(`::notice::${red.line}`);
  process.exit(exitCode);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[SOURCE-HEALTH-UNAVAILABLE]", message);
  // Same line as the judged path: an unavailable run is a fault with no queue, and it says so rather than leaving the
  // reader to infer it from the absence of targets.
  console.log(`::notice::${classifySourceHealthRed({ exitCode: 2, gateError: message, deadTargetIds: [] }).line}`);
  process.exit(2);
});
