/**
 * Cloudflare Scheduled Ingest Watchdog Worker
 *
 * Checks ingestion cadence every 15 minutes.
 * If normal 4-hour cadence is overdue by 45 minutes (total 285 minutes) and no Python
 * run is queued or running, dispatches the python-ingest workflow on main with
 * cron-equivalent inputs and watchdog: true.
 *
 * Safe & Truthful Guarantees:
 * 1. GET /check is strictly read-only inspection.
 * 2. Manual dispatch requires authenticated explicit POST /dispatch with Bearer secret.
 * 3. Freshness is derived from verified production-write cohort jobs on main.
 * 4. Tracks cohorts independently (non-workday and workday); dry-runs, skip-only, and other branches excluded.
 * 5. Bounded attempt cooldown (45m) prevents rapid retry loops after an attempt, whatever it produced: a dispatch that
 *    ran, a run the admission gate skipped, or a failure. The cooldown measures attempts made, not failures observed
 *    (1 Jan 2027).
 * 6. Shared cadence (240m) and grace (45m) = 285m threshold; 200m-old successful cohort is never rewritten.
 * 7. Strictly validates runs/jobs API schemas; empty jobs or malformed types fail closed.
 * 8. Full Retry-After honored (seconds or HTTP-date); exceeding budget defers visibly without early retrying.
 * 9. Ambiguous dispatch POST never blindly retried; rechecks run state before failing closed.
 * 10. /health returns not-ready (503) for stale or unverifiable ingestion state.
 * 11. Secondary heartbeat target: dispatches a scheduled workflow whose own cron fires are unreliable
 *     (source-health-cron.yml) when its newest run on the branch is older than its cadence + grace, with
 *     an independent cooldown read from that workflow's run history. Never changes the ingest verdict above.
 * 12. Slot alignment (1 Jan 2027): python-ingest's admission gate is per slot - 6 hours anchored at :20 UTC - so a
 *     dispatch made inside a slot that has already been served is refused. Once a skip has been seen inside the current
 *     slot, the worker waits for the next slot to open and dispatches then, instead of POSTing into a refusal every 15
 *     minutes. There is no bypass flag: the wait reuses the gate's own notion of a slot.
 */

export interface Env {
  GITHUB_TOKEN?: string;
  REPO_OWNER?: string;
  REPO_NAME?: string;
  WORKFLOW_FILE?: string;
  TARGET_BRANCH?: string;
  CADENCE_MINUTES?: string;
  OVERDUE_GRACE_MINUTES?: string;
  STALE_JOB_THRESHOLD_MINUTES?: string;
  ATTEMPT_COOLDOWN_MINUTES?: string;
  ALERT_WEBHOOK_URL?: string;
  DISPATCH_SECRET?: string;
  // Secondary target: a scheduled workflow that only needs a heartbeat. Off when the file is empty
  // or "off".
  HEALTH_WORKFLOW_FILE?: string;
  HEALTH_CADENCE_MINUTES?: string;
  HEALTH_OVERDUE_GRACE_MINUTES?: string;
  HEALTH_ATTEMPT_COOLDOWN_MINUTES?: string;
}

export interface WatchdogAlert {
  type: "config_error" | "stale_job" | "dispatch_failed" | "ingestion_stale" | "cohort_failed" | "webhook_error" | "health_workflow_stale";
  message: string;
  details?: Record<string, any>;
}

export interface ValidatedConfig {
  owner: string;
  repo: string;
  token: string;
  workflow: string;
  branch: string;
  cadenceMinutes: number;
  graceMinutes: number;
  overdueThresholdMinutes: number; // cadence + grace (default 285)
  staleJobMinutes: number;
  attemptCooldownMinutes: number;
  alertWebhookUrl?: string;
  dispatchSecret?: string;
}

/**
 * The slot the ingest admission gate admits, as the workflow declares it (1 Jan 2027).
 *
 * `.github/workflows/python-ingest.yml` sets `SLOT_HOURS: "6"` and `SLOT_ANCHOR_MINUTE: "20"`, so the gate's slots open
 * at 00:20, 06:20, 12:20 and 18:20 UTC. A cohort is fresh for the gate when it ran successfully since the current slot
 * opened, which is why a dispatch inside a slot that is already served is refused however overdue this worker believes
 * the cohort is. The drift cell in test/index.test.ts reads both values out of the workflow file, so this copy cannot
 * rot silently.
 */
export const INGEST_SLOT_HOURS = 6;
export const INGEST_SLOT_ANCHOR_MINUTE = 20;

/** The instant the slot containing `nowMs` opened, in UTC. Before 00:20 the open slot is the previous day's 18:20. */
export function ingestSlotOpenedAtMs(nowMs: number): number {
  const d = new Date(nowMs);
  const midnightAnchor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, INGEST_SLOT_ANCHOR_MINUTE);
  const slotMs = INGEST_SLOT_HOURS * 60 * 60 * 1000;
  return midnightAnchor + Math.floor((nowMs - midnightAnchor) / slotMs) * slotMs;
}

export interface CohortStatus {
  lastSuccessMs?: number;
  lastSuccessMinutesAgo?: number;
  lastAttemptMs?: number;
  lastAttemptMinutesAgo?: number;
  /** The most recent attempt's ingest step failed: freshness must not be measured past it. */
  lastAttemptFailed?: boolean;
  /**
   * What the most recent attempt produced (1 Jan 2027): a dispatch that ran, a run the admission gate skipped, or a
   * failure. A skip is an attempt that was made and refused, so it arms the cooldown exactly as a failure does.
   */
  lastAttemptOutcome?: "dispatched" | "skipped" | "failed";
  /** The attempt before that failed too, which is what the cooldown is for. */
  previousAttemptFailed?: boolean;
  status: "healthy" | "overdue" | "attempt_cooldown" | "never_succeeded";
}

export interface InspectionReport {
  healthy: boolean;
  activeRun?: {
    id: number;
    status: string;
    durationMinutes: number;
    stale: boolean;
  };
  cohorts: {
    "non-workday": CohortStatus;
    "workday": CohortStatus;
  };
  staleCohorts: string[];
  failedCohorts: string[];
  attemptCooldownActive: boolean;
  actionRecommended: "dispatch" | "none" | "stale_job_alert" | "cooldown_wait";
  reason: string;
}

export interface WatchdogCheckResult {
  action: "dispatched" | "none" | "stale_job_reported" | "cooldown_wait" | "slot_wait";
  reason: string;
  targetCohort?: "both" | "non-workday" | "workday";
  overdueMinutes?: number;
  durationMinutes?: number;
  runId?: number | string;
  cohortsFailed?: string[];
  ref?: string;
}

// In-memory alert deduplication cache: fingerprint -> timestamp (ms).
// Best-effort across Cloudflare Worker isolates (resets on isolate recycle).
const recentAlerts = new Map<string, number>();
const ALERT_DEDUPE_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function clearAlertCache(): void {
  recentAlerts.clear();
}

/**
 * Validates environment configuration and enforces timing value bounds.
 */
/**
 * True when this cohort's ingest step failed, not merely when the job did.
 *
 * The ingest step ("Run ingestion") is the one that fetches, persists and expires. The steps after it
 * (rate-limit report, cooldown state, cohort summary, artifact upload) can fail while the data is fresh,
 * and a cancelled ingest never produced data at all. This is the same rule the workflow's own admission gate
 * applies; the gate's version, attempt_failed(), lands in #1771 and does not exist on main yet, so the two
 * agree by construction rather than by sharing code.
 */
export function ingestAttemptFailed(prodJob: any): boolean {
  const steps = Array.isArray(prodJob?.steps) ? prodJob.steps : [];
  for (const step of steps) {
    if (step && step.name === "Run ingestion") {
      return step.conclusion !== "success";
    }
  }
  return prodJob?.conclusion !== "success";
}

export function validateConfig(env: Env): ValidatedConfig {
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("Missing GITHUB_TOKEN: watchdog cannot authenticate to GitHub Actions API");
  }

  // The alert destination is optional: the watchdog's job is to dispatch the missing workflow, and the workflow
  // itself emails the owner when it finds a problem (source-health-cron). Without a destination an alert is
  // logged and dropped rather than the whole tick failing and taking the dispatch down with it.
  const webhookUrl = env.ALERT_WEBHOOK_URL?.trim() || undefined;
  if (webhookUrl) {
    let parsed: URL;
    try {
      parsed = new URL(webhookUrl);
    } catch {
      throw new Error("Invalid ALERT_WEBHOOK_URL: must be a valid URL");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("Invalid ALERT_WEBHOOK_URL protocol: must be HTTP or HTTPS");
    }
  }

  const parseBoundedTiming = (
    val: string | undefined,
    defaultVal: number,
    name: string,
    minVal: number,
    maxVal: number
  ): number => {
    if (val === undefined || val.trim() === "") return defaultVal;
    const n = Number(val);
    if (!Number.isFinite(n) || Number.isNaN(n) || !Number.isInteger(n) || n < minVal || n > maxVal) {
      throw new Error(
        `Invalid timing value for ${name}: must be an integer between ${minVal} and ${maxVal}, got "${val}"`
      );
    }
    return n;
  };

  const cadenceMinutes = parseBoundedTiming(env.CADENCE_MINUTES, 240, "CADENCE_MINUTES", 15, 1440);
  const graceMinutes = parseBoundedTiming(env.OVERDUE_GRACE_MINUTES, 45, "OVERDUE_GRACE_MINUTES", 0, 360);
  const staleJobMinutes = parseBoundedTiming(env.STALE_JOB_THRESHOLD_MINUTES, 120, "STALE_JOB_THRESHOLD_MINUTES", 15, 720);
  const attemptCooldownMinutes = parseBoundedTiming(env.ATTEMPT_COOLDOWN_MINUTES, 45, "ATTEMPT_COOLDOWN_MINUTES", 5, 360);

  return {
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    token,
    workflow: env.WORKFLOW_FILE?.trim() || "python-ingest.yml",
    branch: env.TARGET_BRANCH?.trim() || "main",
    cadenceMinutes,
    graceMinutes,
    overdueThresholdMinutes: cadenceMinutes + graceMinutes, // 285 min
    staleJobMinutes,
    attemptCooldownMinutes,
    alertWebhookUrl: webhookUrl,
    dispatchSecret: env.DISPATCH_SECRET?.trim() || undefined,
  };
}

/**
 * Parses Retry-After header as either delta-seconds or HTTP-date.
 */
export function parseRetryAfter(headerVal: string | null | undefined, nowMs: number = Date.now()): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (/^\d+$/.test(trimmed)) {
    const sec = parseInt(trimmed, 10);
    return Number.isFinite(sec) && sec >= 0 ? sec : null;
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const diffSec = Math.ceil((parsedDate - nowMs) / 1000);
    return Math.max(0, diffSec);
  }
  return null;
}

/**
 * Fetch wrapper with explicit timeout and bounded retries honoring full Retry-After.
 * If Retry-After exceeds maxRetryBudgetSeconds, defers visibly without early retrying.
 */
export async function fetchWithRetry(
  url: string,
  options: RequestInit,
  fetchFn: typeof fetch = fetch,
  maxRetries = 2,
  timeoutMs = 15000,
  maxRetryBudgetSeconds = 30,
  nowMs: number = Date.now()
): Promise<Response> {
  let attempt = 0;
  while (true) {
    attempt++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetchFn(url, {
        ...options,
        signal: controller.signal,
      });
      clearTimeout(timer);

      // Check for rate limit or temporary server failure
      if ((res.status === 429 || res.status === 503) && attempt <= maxRetries) {
        const retryAfterHeader = res.headers.get("Retry-After");
        const retrySeconds = parseRetryAfter(retryAfterHeader, nowMs);

        if (retrySeconds !== null) {
          if (retrySeconds > maxRetryBudgetSeconds) {
            throw new Error(
              `Rate limited with Retry-After (${retrySeconds}s) exceeding retry budget (${maxRetryBudgetSeconds}s); deferring execution.`
            );
          }
          await new Promise((resolve) => setTimeout(resolve, retrySeconds * 1000));
          continue;
        }

        // Standard exponential backoff when no header is present
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
        continue;
      }

      return res;
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.message?.includes("exceeding retry budget")) {
        throw err;
      }
      if (attempt <= maxRetries && err?.name !== "AbortError") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        continue;
      }
      throw err;
    }
  }
}

export async function sendAlert(
  env: Env,
  alert: WatchdogAlert,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<void> {
  const webhookUrl = env.ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    console.log(`[Watchdog Alert] no ALERT_WEBHOOK_URL configured; alert not sent: ${alert.type}: ${alert.message}`);
    return;
  }

  // Best-effort in-memory deduplication within isolate
  const dedupeKey = `${alert.type}:${alert.message}`;
  const lastSent = recentAlerts.get(dedupeKey);
  if (lastSent && nowMs - lastSent < ALERT_DEDUPE_TTL_MS) {
    console.log(`[Watchdog Alert] Suppressing duplicate alert: ${dedupeKey}`);
    return;
  }

  const payload = {
    text: `[CarrierHound Watchdog Alert] *${alert.type.toUpperCase()}*: ${alert.message}`,
    alertType: alert.type,
    message: alert.message,
    details: alert.details,
    timestamp: new Date(nowMs).toISOString(),
  };

  const res = await fetchWithRetry(
    webhookUrl,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    fetchFn,
    2,
    10000,
    15,
    nowMs
  );

  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Webhook alert failed with HTTP ${res.status}: ${errBody}`);
  }

  recentAlerts.set(dedupeKey, nowMs);
}

/**
 * Genuinely READ-ONLY inspection of ingestion status on main.
 * Strictly validates runs/jobs API response schemas, enforces pagination bounds,
 * and tracks cohorts independently.
 */
export async function inspectIngestionStatus(
  env: Env,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<InspectionReport> {
  const config = validateConfig(env);
  const { owner, repo, token, workflow, branch, overdueThresholdMinutes, staleJobMinutes, attemptCooldownMinutes } = config;

  const MAX_PAGES = 3;
  const PER_PAGE = 30;
  let page = 1;
  const allRuns: any[] = [];
  let totalCount = 0;

  while (page <= MAX_PAGES) {
    const runsUrl = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=${PER_PAGE}&page=${page}`;
    const runsRes = await fetchWithRetry(
      runsUrl,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "carrier-hound-ingest-watchdog",
        },
      },
      fetchFn,
      2,
      15000,
      30,
      nowMs
    );

    if (!runsRes.ok) {
      const errText = await runsRes.text().catch(() => "");
      throw new Error(`GitHub API request failed with status ${runsRes.status}: ${errText}`);
    }

    let runsData: any;
    try {
      runsData = await runsRes.json();
    } catch (err: any) {
      throw new Error(`Invalid JSON in runs API response: ${err?.message}`);
    }

    // Strict schema validation of runs API response
    if (typeof runsData !== "object" || runsData === null || Array.isArray(runsData)) {
      throw new Error("Invalid runs API response schema: expected object, got non-object");
    }
    if (!Array.isArray(runsData.workflow_runs)) {
      throw new Error("Invalid runs API response schema: missing or malformed 'workflow_runs' array");
    }
    if (typeof runsData.total_count !== "number" || !Number.isFinite(runsData.total_count)) {
      throw new Error("Invalid runs API response schema: missing or non-numeric 'total_count'");
    }

    totalCount = runsData.total_count;
    const pageRuns = runsData.workflow_runs;

    // Detect inconsistent API state: nonzero total_count with empty page
    if (page === 1 && totalCount > 0 && pageRuns.length === 0) {
      throw new Error(`Inconsistent runs API response: nonzero total_count (${totalCount}) with empty page.`);
    }

    // Validate each run in page
    for (const r of pageRuns) {
      if (typeof r !== "object" || r === null) {
        throw new Error("Invalid run schema: run entry is not an object");
      }
      if (typeof r.id !== "number" || typeof r.head_branch !== "string" || typeof r.status !== "string") {
        throw new Error(`Invalid run schema: missing required fields in run #${r?.id}`);
      }
      allRuns.push(r);
    }

    // Stop paginating if page is incomplete or we have received all runs
    if (pageRuns.length < PER_PAGE || allRuns.length >= totalCount) {
      break;
    }
    page++;
  }

  // Filter strictly to runs on target branch (main)
  const runs = allRuns.filter((r) => r.head_branch === branch);

  // Inconsistent evidence check:
  // Foreign-branch entries in branch-scoped response, or total_count > 0 with zero matching main runs
  const foreignBranchRuns = allRuns.filter((r) => r.head_branch !== branch);
  if (foreignBranchRuns.length > 0 || (totalCount > 0 && runs.length === 0)) {
    throw new Error(
      `Inconsistent runs evidence: branch-scoped response contains ${foreignBranchRuns.length} foreign-branch entries or total_count > 0 (${totalCount}) with zero matching runs on ${branch}; failing closed to not-ready.`
    );
  }

  // Verified bootstrap check: ONLY when total_count === 0 AND complete history is empty
  const isVerifiedBootstrap = totalCount === 0 && allRuns.length === 0;

  // If bound blocked verification without finding main runs while more runs exist
  if (!isVerifiedBootstrap && runs.length === 0 && allRuns.length < totalCount) {
    throw new Error(
      `History verification truncated at pagination bound (max ${MAX_PAGES} pages, ${allRuns.length}/${totalCount} runs); failing closed to not-ready.`
    );
  }

  // 1. Check for active (queued or in_progress) runs
  const activeRun = runs.find((r) => r.status === "queued" || r.status === "in_progress");
  let activeRunInfo: InspectionReport["activeRun"] = undefined;

  if (activeRun) {
    const startedAt = new Date(activeRun.run_started_at || activeRun.created_at).getTime();
    const durationMinutes = Math.max(0, Math.floor((nowMs - startedAt) / 60000));
    const isStale = durationMinutes >= staleJobMinutes;
    activeRunInfo = {
      id: activeRun.id,
      status: activeRun.status,
      durationMinutes,
      stale: isStale,
    };
  }

  // 2. Inspect completed runs and derive per-cohort verified production-write outcomes
  const completedRuns = runs.filter((r) => r.status === "completed");

  const cohorts: InspectionReport["cohorts"] = {
    "non-workday": { status: "never_succeeded" },
    "workday": { status: "never_succeeded" },
  };

  const failedCohortsSet = new Set<string>();

  for (const run of completedRuns) {
    const runTime = new Date(run.updated_at || run.created_at).getTime();

    // Fetch jobs for this run to verify actual cohort jobs
    const jobsUrl = `https://api.github.com/repos/${owner}/${repo}/actions/runs/${run.id}/jobs?per_page=100`;
    const jobsRes = await fetchWithRetry(
      jobsUrl,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "User-Agent": "carrier-hound-ingest-watchdog",
        },
      },
      fetchFn,
      2,
      15000,
      30,
      nowMs
    );

    if (!jobsRes.ok) {
      throw new Error(`Failed to fetch jobs for run #${run.id}: HTTP ${jobsRes.status}`);
    }

    let jobsData: any;
    try {
      jobsData = await jobsRes.json();
    } catch (err: any) {
      throw new Error(`Invalid JSON in jobs API response for run #${run.id}: ${err?.message}`);
    }

    // Strict schema validation of jobs API response
    if (typeof jobsData !== "object" || jobsData === null || Array.isArray(jobsData)) {
      throw new Error(`Invalid jobs API schema for run #${run.id}: expected object`);
    }
    if (!Array.isArray(jobsData.jobs)) {
      throw new Error(`Invalid jobs API schema for run #${run.id}: missing or malformed 'jobs' array`);
    }

    const jobs = jobsData.jobs;

    // Fail closed if completed run has empty jobs
    if (jobs.length === 0) {
      throw new Error(`Unverifiable history: completed run #${run.id} has empty jobs list.`);
    }

    for (const j of jobs) {
      if (typeof j !== "object" || j === null || typeof j.name !== "string" || typeof j.status !== "string") {
        throw new Error(`Invalid job schema in run #${run.id}: missing name or status`);
      }
    }

    // A run the admission gate skipped has no cohort job at all: the gate exits before the ingestion jobs exist. That is
    // how a skip is told apart from a dry run, which does run its cohort jobs (1 Jan 2027).
    const skipOnlyRun = !jobs.some((j: any) => j.name.includes("[non-workday]") || j.name.includes("[workday]"));

    // Check each cohort job in this run
    for (const c of ["non-workday", "workday"] as const) {
      // Find production write job for this cohort:
      // Pattern: "Python ingestion [cohort] (write-production-expire)"
      const prodJob = jobs.find((j: any) =>
        j.name.includes(`[${c}]`) && j.name.includes("(write-production-expire)")
      );

      if (prodJob) {
        // Track latest attempt, and the outcome of the one before it: the cooldown holds back a second
        // consecutive failure, not the first retry after a success.
        if (!cohorts[c].lastAttemptMs || runTime > cohorts[c].lastAttemptMs!) {
          cohorts[c].previousAttemptFailed = cohorts[c].lastAttemptFailed;
          cohorts[c].lastAttemptMs = runTime;
          cohorts[c].lastAttemptMinutesAgo = Math.max(0, Math.floor((nowMs - runTime) / 60000));
          cohorts[c].lastAttemptFailed = ingestAttemptFailed(prodJob);
          cohorts[c].lastAttemptOutcome = ingestAttemptFailed(prodJob) ? "failed" : "dispatched";
        } else if (cohorts[c].previousAttemptFailed === undefined) {
          // Runs arrive newest first, so this is the attempt before the latest one.
          cohorts[c].previousAttemptFailed = ingestAttemptFailed(prodJob);
        }

        if (prodJob.conclusion === "success") {
          if (!cohorts[c].lastSuccessMs || runTime > cohorts[c].lastSuccessMs!) {
            cohorts[c].lastSuccessMs = runTime;
            cohorts[c].lastSuccessMinutesAgo = Math.max(0, Math.floor((nowMs - runTime) / 60000));
          }
        } else if (prodJob.conclusion === "failure") {
          failedCohortsSet.add(c);
        }
      } else if (skipOnlyRun) {
        // A skip is an attempt that was made and refused, and nothing else records that it happened (1 Jan 2027).
        // Was: "Jobs matching (dry-run) or skip-only runs have no prodJob and are ignored". Ignoring the skip is what
        // let the worker POST into a refusal every 15 minutes: the cooldown below reads failures, a skip is not one,
        // and the run history showed nothing at all. The state now is that a skip is an attempt with outcome "skipped",
        // it arms the cooldown like any other attempt, and it is what the slot wait reads to know the gate refused.
        if (!cohorts[c].lastAttemptMs || runTime > cohorts[c].lastAttemptMs!) {
          cohorts[c].previousAttemptFailed = cohorts[c].lastAttemptFailed;
          cohorts[c].lastAttemptMs = runTime;
          cohorts[c].lastAttemptMinutesAgo = Math.max(0, Math.floor((nowMs - runTime) / 60000));
          cohorts[c].lastAttemptFailed = false;
          cohorts[c].lastAttemptOutcome = "skipped";
        }
      }
      // A dry run has its cohort jobs and no production job, so it stays ignored: it writes nothing, and it is not an
      // attempt at the cadence.
    }

    // Stop searching once both cohorts have found their most recent success
    if (cohorts["non-workday"].lastSuccessMs && cohorts["workday"].lastSuccessMs) {
      break;
    }
  }

  // 3. Evaluate freshness and attempt cooldown per cohort
  const staleCohorts: string[] = [];
  let attemptCooldownActive = false;

  for (const c of ["non-workday", "workday"] as const) {
    const ch = cohorts[c];
    // A failed attempt resets the clock: measuring freshness only from the last success turns one failed
    // run into a hole the length of the threshold, and nothing is dispatched in it.
    const isHealthy =
      ch.lastSuccessMinutesAgo !== undefined &&
      ch.lastSuccessMinutesAgo <= overdueThresholdMinutes &&
      !ch.lastAttemptFailed;

    if (isHealthy) {
      ch.status = "healthy";
    } else {
      staleCohorts.push(c);
      const consecutiveFailures = ch.lastAttemptFailed === true && ch.previousAttemptFailed === true;
      // A skipped attempt is an attempt: the worker made it, the gate refused it, and nothing else records that it
      // happened. Arming the cooldown on it is what stops the 15-minute POST loop (1 Jan 2027).
      const skippedRecently =
        ch.lastAttemptOutcome === "skipped" &&
        ch.lastAttemptMinutesAgo !== undefined &&
        ch.lastAttemptMinutesAgo < attemptCooldownMinutes;
      if (
        (consecutiveFailures || skippedRecently) &&
        ch.lastAttemptMinutesAgo !== undefined &&
        ch.lastAttemptMinutesAgo < attemptCooldownMinutes
      ) {
        ch.status = "attempt_cooldown";
        attemptCooldownActive = true;
      } else if (ch.lastSuccessMinutesAgo !== undefined) {
        ch.status = "overdue";
      } else {
        ch.status = "never_succeeded";
      }
    }
  }

  // Determine overall action recommendation
  let actionRecommended: InspectionReport["actionRecommended"] = "none";
  let reason = "Ingestion cadence is healthy across all cohorts.";

  if (activeRunInfo) {
    if (activeRunInfo.stale) {
      actionRecommended = "stale_job_alert";
      reason = `Run #${activeRunInfo.id} has been ${activeRunInfo.status} for ${activeRunInfo.durationMinutes}m (>= ${staleJobMinutes}m threshold).`;
    } else {
      actionRecommended = "none";
      reason = `Run #${activeRunInfo.id} is currently ${activeRunInfo.status} (${activeRunInfo.durationMinutes}m elapsed); skipping catch-up.`;
    }
  } else if (staleCohorts.length > 0) {
    if (attemptCooldownActive) {
      actionRecommended = "cooldown_wait";
      reason = `Ingestion overdue for [${staleCohorts.join(", ")}], but attempt cooldown is active (${attemptCooldownMinutes}m). Skipping dispatch to prevent retry loop.`;
    } else {
      actionRecommended = "dispatch";
      reason = `Ingestion overdue for cohort(s): [${staleCohorts.join(", ")}]. Dispatch required.`;
    }
  }

  const failedCohorts = Array.from(failedCohortsSet);
  const healthy = staleCohorts.length === 0 && failedCohorts.length === 0 && !activeRunInfo?.stale;

  return {
    healthy,
    activeRun: activeRunInfo,
    cohorts,
    staleCohorts,
    failedCohorts,
    attemptCooldownActive,
    actionRecommended,
    reason,
  };
}

/**
 * Reconcile ingestion: performs inspection, sends necessary alerts, and if overdue
 * and outside cooldown, dispatches catch-up workflow on main for the stale cohort(s).
 *
 * Guarantees that ambiguous dispatch POSTs (timeouts/network drops) are never blindly retried;
 * instead rechecks run state and fails closed if uncertain.
 */
export async function checkAndReconcileIngestion(
  env: Env,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<WatchdogCheckResult> {
  let inspection: InspectionReport;
  try {
    inspection = await inspectIngestionStatus(env, fetchFn, nowMs);
  } catch (err: any) {
    if (env.ALERT_WEBHOOK_URL) {
      await sendAlert(
        env,
        {
          type: "config_error",
          message: err?.message || "Failed to inspect ingestion status",
          details: { error: String(err) },
        },
        fetchFn,
        nowMs
      ).catch(() => {});
    }
    throw err;
  }

  const config = validateConfig(env);
  const { owner, repo, token, workflow, branch, attemptCooldownMinutes } = config;

  // 1. Report stale active job
  if (inspection.activeRun?.stale) {
    await sendAlert(
      env,
      {
        type: "stale_job",
        message: inspection.reason,
        details: {
          runId: inspection.activeRun.id,
          status: inspection.activeRun.status,
          durationMinutes: inspection.activeRun.durationMinutes,
        },
      },
      fetchFn,
      nowMs
    );
    return {
      action: "stale_job_reported",
      runId: inspection.activeRun.id,
      durationMinutes: inspection.activeRun.durationMinutes,
      reason: inspection.reason,
    };
  }

  if (inspection.activeRun) {
    return {
      action: "none",
      runId: inspection.activeRun.id,
      durationMinutes: inspection.activeRun.durationMinutes,
      reason: inspection.reason,
    };
  }

  // 2. Alert on failed cohorts
  if (inspection.failedCohorts.length > 0) {
    await sendAlert(
      env,
      {
        type: "cohort_failed",
        message: `Recent ingestion runs had failed cohort(s): ${inspection.failedCohorts.join(", ")}`,
        details: { failedCohorts: inspection.failedCohorts },
      },
      fetchFn,
      nowMs
    );
  }

  // 3. Attempt cooldown active: do not dispatch
  if (inspection.attemptCooldownActive && inspection.staleCohorts.length > 0) {
    return {
      action: "cooldown_wait",
      reason: inspection.reason,
      cohortsFailed: inspection.failedCohorts.length > 0 ? inspection.failedCohorts : undefined,
    };
  }

  // 3b. Ingest dispatch pre-record. Covers the gap the run-history cooldown cannot: a dispatch that is
  // accepted but never produces a run leaves nothing to read, so without this the next tick would POST again.
  if (inspection.staleCohorts.length > 0) {
    const lastIngestAttempt = recentIngestDispatches.get(workflow);
    if (lastIngestAttempt !== undefined && nowMs - lastIngestAttempt < attemptCooldownMinutes * 60000) {
      return {
        action: "cooldown_wait",
        reason: `dispatched ${Math.round((nowMs - lastIngestAttempt) / 60000)}m ago in this isolate; cooldown is ${attemptCooldownMinutes}m`,
        cohortsFailed: inspection.failedCohorts.length > 0 ? inspection.failedCohorts : undefined,
      };
    }
  }

  // 3c. Slot alignment (1 Jan 2027). The gate is per slot, not per minute: it admits a cohort only while that cohort has
  // not run successfully since the current slot opened - 6 hours anchored at :20 UTC. A dispatch made inside a slot that
  // is already served is therefore refused, and the refusal leaves a run with no cohort job, which before this change
  // was invisible to the cooldown and let the worker POST again 15 minutes later, forever. Waiting is the recovery, and
  // there is no bypass flag: the wait uses the gate's own notion of a slot, so the two cannot disagree about which
  // dispatch is allowed.
  //
  // WHY THIS NEEDS NO DEFERRAL, WHICH IS THE FIRST THING A READER SHOULD DOUBT. The cron is `*/15`, so the worker fires
  // at :00, :15, :30 and :45 and never at :20, and the obvious reading is that the next fire lands inside the same slot
  // and is refused again. It does not, because the wait is anchored to the SLOT BOUNDARY and not to the :20 minute: the
  // condition below is "the slot is served - a skip OR a success at or after the instant the current slot opened" - so
  // the first fire after the boundary
  // :30 or :45, at most 15 minutes after the slot opens - is already in a NEW slot, and a cohort with no success in that
  // new slot is admitted by the gate. A deferral to :20 exactly (a Durable Object alarm, or a re-entry that outlives the
  // request) would buy those ten minutes and cost a stateful object with its own binding and migrations; it is not what
  // makes recovery work, and adding it would hide that the slot boundary is the thing doing the work.
  if (inspection.staleCohorts.length > 0) {
    const slotOpenedAt = ingestSlotOpenedAtMs(nowMs);
    // A slot is served when the gate has already said yes to it, and the gate says yes to a cohort that has run
    // successfully since the slot opened. So there are TWO ways a dispatch into this slot is refused, and only the
    // first was here until 2 Jan 2027:
    //   - a skip at or after the slot boundary, which is the refusal itself; or
    //   - a SUCCESS at or after the slot boundary, which is the run the gate is protecting: it will refuse every
    //     dispatch for the rest of the slot, and the refusal then lands in the dispatcher's idempotency window.
    // Waiting on the skip alone missed the second. On 1 Jan at 18:00:42Z the worker dispatched into the 12:20Z slot,
    // which rn287 had already served at 12:58Z; the gate refused it as it had to, and the dispatcher's 20-minute
    // idempotency window read that refused run as "this fire already has one" and skipped the real 18:20Z fire. The
    // corpus did not move again that evening. A success inside the slot is therefore the same signal as a skip, and
    // the worker can see it without dispatching: it already reads lastSuccessMinutesAgo.
    const slotServed = inspection.staleCohorts.some((c) => {
      const ch = inspection.cohorts[c as "non-workday" | "workday"];
      const inThisSlot = (t: number | undefined) => t !== undefined && t >= slotOpenedAt;
      const skipped = ch.lastAttemptOutcome === "skipped" && inThisSlot(ch.lastAttemptMs);
      const succeeded = inThisSlot(ch.lastSuccessMs);
      return skipped || succeeded;
    });
    if (slotServed) {
      const nextSlotAt = slotOpenedAt + INGEST_SLOT_HOURS * 60 * 60 * 1000;
      return {
        action: "slot_wait",
        reason:
          `Ingestion overdue for [${inspection.staleCohorts.join(", ")}], and this slot is already served - a run in it ` +
          `succeeded or was refused by the admission gate (the slot opened ${new Date(slotOpenedAt).toISOString()}). ` +
          `Waiting for the next slot at ${new Date(nextSlotAt).toISOString()} rather than dispatching into a refusal that ` +
          `the dispatcher would then read as this fire's run. ${inspection.reason}`,
        cohortsFailed: inspection.failedCohorts.length > 0 ? inspection.failedCohorts : undefined,
      };
    }
  }

  // 4. Cadence check & dispatch
  if (inspection.staleCohorts.length > 0) {
    // Determine target cohort: do not rewrite healthy cohort if only one is degraded
    let targetCohort: "both" | "non-workday" | "workday" = "both";
    if (inspection.staleCohorts.length === 1) {
      targetCohort = inspection.staleCohorts[0] as "non-workday" | "workday";
    }

    console.log(`[Watchdog] Dispatching catch-up for cohort "${targetCohort}" on ${branch}...`);

    const dispatchUrl = `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/dispatches`;
    const dispatchPayload = {
      ref: branch,
      inputs: {
        cohort: targetCohort,
        mode: "write-production-expire",
        confirm: "WRITE PRODUCTION AND EXPIRE",
        watchdog: true,
      },
    };

    // Recorded before the request, exactly as the health target does: a dispatch that starts nothing still
    // burns its cooldown, so a broken pipeline cannot be POSTed to every 15 minutes.
    recentIngestDispatches.set(workflow, nowMs);

    let dispatchRes: Response;
    try {
      // Dispatch POST has a strict 15s timeout and is NOT blindly retried on network failure
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      dispatchRes = await fetchFn(dispatchUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github.v3+json",
          "Content-Type": "application/json",
          "User-Agent": "carrier-hound-ingest-watchdog",
        },
        body: JSON.stringify(dispatchPayload),
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch (postErr: any) {
      // Network drop or timeout ambiguity: NEVER blindly retry dispatch POST!
      console.warn("[Watchdog] Ambiguous dispatch POST error; rechecking workflow run state...", postErr);
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Recheck run state
      try {
        const verifyRes = await fetchFn(
          `https://api.github.com/repos/${owner}/${repo}/actions/workflows/${workflow}/runs?branch=${branch}&per_page=5`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              Accept: "application/vnd.github.v3+json",
              "User-Agent": "carrier-hound-ingest-watchdog",
            },
          }
        );
        if (verifyRes.ok) {
          const vData = (await verifyRes.json()) as any;
          const latestRun = vData.workflow_runs?.[0];
          if (latestRun) {
            const ageSec = Math.floor((Date.now() - new Date(latestRun.created_at).getTime()) / 1000);
            if (ageSec < 120 && (latestRun.status === "queued" || latestRun.status === "in_progress")) {
              return {
                action: "dispatched",
                targetCohort,
                ref: branch,
                runId: latestRun.id,
                reason: "Dispatch confirmed via state recheck after ambiguous network response.",
              };
            }
          }
        }
      } catch {
        // Fall through to fail closed
      }

      const alertMsg = `Ambiguous dispatch POST outcome: ${postErr?.message || postErr}; run state unconfirmed. Failing closed to prevent double-dispatch.`;
      await sendAlert(
        env,
        {
          type: "dispatch_failed",
          message: alertMsg,
          details: { url: dispatchUrl },
        },
        fetchFn,
        nowMs
      ).catch(() => {});
      throw new Error(alertMsg);
    }

    if (dispatchRes.status !== 204 && !dispatchRes.ok) {
      const errText = await dispatchRes.text().catch(() => "");
      const alertMsg = `Watchdog catch-up dispatch failed with status ${dispatchRes.status}: ${errText}`;
      await sendAlert(
        env,
        {
          type: "dispatch_failed",
          message: alertMsg,
          details: { status: dispatchRes.status, url: dispatchUrl },
        },
        fetchFn,
        nowMs
      );
      throw new Error(alertMsg);
    }

    return {
      action: "dispatched",
      targetCohort,
      ref: branch,
      reason: inspection.reason,
      cohortsFailed: inspection.failedCohorts.length > 0 ? inspection.failedCohorts : undefined,
    };
  }

  return {
    action: "none",
    reason: inspection.reason,
    cohortsFailed: inspection.failedCohorts.length > 0 ? inspection.failedCohorts : undefined,
  };
}

/**
 * Secondary target: a scheduled workflow whose only job is a heartbeat.
 *
 * `source-health-cron.yml` is the gate that notices when ingestion stops, and it is itself a scheduled
 * workflow. GitHub's schedule trigger is best effort: between 6 and 10 Dec 2026 it dropped every fire of
 * that workflow, so the gate that should have caught a dead pipeline never ran. This target dispatches it
 * when its newest run on the branch is older than cadence + grace, using the same bounded attempt cooldown
 * as the ingest catch-up so a dispatch that fails to start a run cannot become a 15-minute retry loop.
 *
 * It is deliberately independent of the cohort logic: its own fetch, its own cooldown, its own alert, and
 * it never changes the result of `checkAndReconcileIngestion`.
 */
export interface HealthTargetConfig {
  owner: string;
  repo: string;
  workflow: string;
  branch: string;
  cadenceMinutes: number;
  graceMinutes: number;
  overdueThresholdMinutes: number;
  attemptCooldownMinutes: number;
}

export interface HealthTargetCheckResult {
  action: "disabled" | "none" | "cooldown_wait" | "dispatched" | "dispatch_failed";
  reason: string;
  workflow?: string;
  ageMinutes?: number;
  runId?: number;
}

const recentHealthDispatches = new Map<string, number>();

// Ingest dispatch pre-record, the same shape as the health target's. The ingest path's durable cooldown is
// read from run history, and a dispatch that starts no run leaves no history at all: a 204 whose run dies
// before it creates the cohort job would otherwise be re-sent on the next tick, every 15 minutes, to a
// pipeline that is already broken. Recorded before the POST so the attempt exists even when the run does not.
const recentIngestDispatches = new Map<string, number>();

/** Test hook: forget ingest dispatch attempts recorded by this isolate. */
export function clearIngestDispatchAttempts(): void {
  recentIngestDispatches.clear();
}

/** Test hook: forget dispatch attempts recorded by this isolate. */
export function clearHealthDispatchAttempts(): void {
  recentHealthDispatches.clear();
}

function parseBoundedInt(
  val: string | undefined,
  defaultVal: number,
  name: string,
  minVal: number,
  maxVal: number
): number {
  if (val === undefined || val.trim() === "") return defaultVal;
  const n = Number(val);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < minVal || n > maxVal) {
    throw new Error(
      `Invalid timing value for ${name}: must be an integer between ${minVal} and ${maxVal}, got "${val}"`
    );
  }
  return n;
}

/**
 * Reads the secondary target from the environment. Returns null when the target is switched off, so a
 * deployment that does not want it needs no other change.
 */
export function validateHealthTargetConfig(env: Env): HealthTargetConfig | null {
  const raw = env.HEALTH_WORKFLOW_FILE?.trim();
  if (raw !== undefined && (raw === "" || raw.toLowerCase() === "off" || raw.toLowerCase() === "false")) {
    return null;
  }
  const workflow = raw || "source-health-cron.yml";
  if (!/^[A-Za-z0-9._-]+\.ya?ml$/.test(workflow)) {
    throw new Error(`Invalid HEALTH_WORKFLOW_FILE: expected a workflow file name, got "${workflow}"`);
  }
  const cadenceMinutes = parseBoundedInt(env.HEALTH_CADENCE_MINUTES, 1440, "HEALTH_CADENCE_MINUTES", 60, 10080);
  const graceMinutes = parseBoundedInt(env.HEALTH_OVERDUE_GRACE_MINUTES, 60, "HEALTH_OVERDUE_GRACE_MINUTES", 0, 1440);
  const attemptCooldownMinutes = parseBoundedInt(
    env.HEALTH_ATTEMPT_COOLDOWN_MINUTES,
    180,
    "HEALTH_ATTEMPT_COOLDOWN_MINUTES",
    5,
    1440
  );
  return {
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    workflow,
    branch: env.TARGET_BRANCH?.trim() || "main",
    cadenceMinutes,
    graceMinutes,
    overdueThresholdMinutes: cadenceMinutes + graceMinutes,
    attemptCooldownMinutes,
  };
}

/**
 * Reads the target's runs on the branch and dispatches it once when the newest completed run is past
 * cadence + grace. Read-only apart from that single dispatch; never retries the POST.
 */
export async function checkAndDispatchHealthWorkflow(
  env: Env,
  fetchFn: typeof fetch = fetch,
  nowMs: number = Date.now()
): Promise<HealthTargetCheckResult> {
  const cfg = validateHealthTargetConfig(env);
  if (!cfg) {
    return { action: "disabled", reason: "HEALTH_WORKFLOW_FILE is off: no secondary target configured" };
  }

  const token = env.GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error("Missing GITHUB_TOKEN: the secondary target cannot authenticate to the GitHub API");
  }
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "carrier-hound-ingest-watchdog",
  };

  const runsUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${cfg.workflow}/runs?branch=${cfg.branch}&per_page=20`;
  const runsRes = await fetchWithRetry(runsUrl, { headers }, fetchFn, 2, 15000, 30, nowMs);
  if (!runsRes.ok) {
    throw new Error(`Secondary target ${cfg.workflow}: GitHub API request failed with status ${runsRes.status}`);
  }
  let runsData: any;
  try {
    runsData = await runsRes.json();
  } catch (err: any) {
    throw new Error(`Secondary target ${cfg.workflow}: invalid JSON in runs API response: ${err?.message}`);
  }
  if (typeof runsData !== "object" || runsData === null || Array.isArray(runsData)) {
    throw new Error("Secondary target: invalid runs API response schema: expected object");
  }
  if (!Array.isArray(runsData.workflow_runs)) {
    throw new Error("Secondary target: invalid runs API response schema: missing 'workflow_runs' array");
  }

  const runs = runsData.workflow_runs.filter(
    (r: any) => typeof r === "object" && r !== null && typeof r.id === "number" && r.head_branch === cfg.branch
  );

  const active = runs.find((r: any) => r.status === "queued" || r.status === "in_progress");
  if (active) {
    return {
      action: "none",
      reason: `a ${active.status} run of ${cfg.workflow} exists`,
      workflow: cfg.workflow,
      runId: active.id,
    };
  }

  let ageMinutes: number | undefined;
  let newestRunId: number | undefined;
  const completed = runs.filter(
    (r: any) => r.status === "completed" && typeof r.created_at === "string" && Number.isFinite(Date.parse(r.created_at))
  );
  if (completed.length > 0) {
    const newest = completed.reduce((a: any, b: any) =>
      Date.parse(a.created_at) >= Date.parse(b.created_at) ? a : b
    );
    ageMinutes = Math.max(0, (nowMs - Date.parse(newest.created_at)) / 60000);
    newestRunId = newest.id;
    if (ageMinutes <= cfg.overdueThresholdMinutes) {
      return {
        action: "none",
        reason: `newest run of ${cfg.workflow} is ${Math.round(ageMinutes)}m old, within the ${cfg.overdueThresholdMinutes}m threshold`,
        workflow: cfg.workflow,
        ageMinutes,
        runId: newestRunId,
      };
    }
  }

  // Attempt cooldown, read from the target's own run history so a recycled isolate cannot lose it.
  // Any run of the target counts as an attempt whatever its conclusion: a dispatch whose run failed or
  // was cancelled must not be re-sent on the next tick either.
  const attempts = runs.filter(
    (r: any) => typeof r.created_at === "string" && Number.isFinite(Date.parse(r.created_at))
  );
  if (attempts.length > 0) {
    const newestAttempt = attempts.reduce((a: any, b: any) =>
      Date.parse(a.created_at) >= Date.parse(b.created_at) ? a : b
    );
    const attemptAgeMs = nowMs - Date.parse(newestAttempt.created_at);
    if (attemptAgeMs < cfg.attemptCooldownMinutes * 60000) {
      return {
        action: "cooldown_wait",
        reason: `newest run ${newestAttempt.id} of ${cfg.workflow} was created ${Math.round(attemptAgeMs / 60000)}m ago, inside the ${cfg.attemptCooldownMinutes}m attempt cooldown`,
        workflow: cfg.workflow,
        ageMinutes,
        runId: newestAttempt.id,
      };
    }
  }

  // Secondary guard for the seconds between an accepted dispatch and its run appearing in the list
  // above. The run history is the durable record; this only covers the gap before it exists, so it is
  // never the reason a cooldown is respected.
  const lastAttempt = recentHealthDispatches.get(cfg.workflow);
  if (lastAttempt !== undefined && nowMs - lastAttempt < cfg.attemptCooldownMinutes * 60000) {
    return {
      action: "cooldown_wait",
      reason: `dispatched ${Math.round((nowMs - lastAttempt) / 60000)}m ago in this isolate; cooldown is ${cfg.attemptCooldownMinutes}m`,
      workflow: cfg.workflow,
      ageMinutes,
      runId: newestRunId,
    };
  }

  const reason =
    ageMinutes === undefined
      ? `no completed run of ${cfg.workflow} on ${cfg.branch}`
      : `newest run of ${cfg.workflow} is ${Math.round(ageMinutes)}m old, past the ${cfg.overdueThresholdMinutes}m threshold`;

  const dispatchUrl = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${cfg.workflow}/dispatches`;
  // Recorded before the request: a dispatch that fails to start a run still consumes the cooldown,
  // so a broken target cannot be POSTed to every 15 minutes.
  recentHealthDispatches.set(cfg.workflow, nowMs);

  let dispatchRes: Response;
  try {
    dispatchRes = await fetchFn(dispatchUrl, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ ref: cfg.branch }),
    });
  } catch (err: any) {
    await sendAlert(
      env,
      {
        type: "dispatch_failed",
        message: `Dispatch of ${cfg.workflow} failed before reaching GitHub: ${err?.message || String(err)}`,
        details: { workflow: cfg.workflow, reason },
      },
      fetchFn,
      nowMs
    ).catch(() => {});
    return { action: "dispatch_failed", reason: `${reason}; dispatch failed: ${err?.message || String(err)}`, workflow: cfg.workflow, ageMinutes, runId: newestRunId };
  }

  if (!dispatchRes.ok) {
    const body = await dispatchRes.text().catch(() => "");
    await sendAlert(
      env,
      {
        type: "dispatch_failed",
        message: `Dispatch of ${cfg.workflow} returned HTTP ${dispatchRes.status}`,
        details: { workflow: cfg.workflow, status: dispatchRes.status, body: body.slice(0, 300), reason },
      },
      fetchFn,
      nowMs
    ).catch(() => {});
    return {
      action: "dispatch_failed",
      reason: `${reason}; dispatch returned HTTP ${dispatchRes.status}`,
      workflow: cfg.workflow,
      ageMinutes,
      runId: newestRunId,
    };
  }

  await sendAlert(
    env,
    {
      type: "health_workflow_stale",
      message: `Dispatched ${cfg.workflow}: ${reason}`,
      details: { workflow: cfg.workflow, ageMinutes: ageMinutes === undefined ? null : Math.round(ageMinutes) },
    },
    fetchFn,
    nowMs
  ).catch(() => {});

  return { action: "dispatched", reason, workflow: cfg.workflow, ageMinutes, runId: newestRunId };
}

export default {
  async scheduled(event: any, env: Env, ctx: any): Promise<void> {
    ctx.waitUntil(
      checkAndReconcileIngestion(env).catch((err) => {
        console.error("[Watchdog Scheduled Handler Error]", err);
      })
    );
    // Independent of the ingest catch-up: a failure here never affects the cohort logic above.
    ctx.waitUntil(
      checkAndDispatchHealthWorkflow(env).catch((err) => {
        console.error("[Watchdog Secondary Target Error]", err);
      })
    );
  },

  async fetch(request: Request, env: Env, ctx: any): Promise<Response> {
    const url = new URL(request.url);

    // 1. Health endpoint: strictly read-only; returns not-ready (503) for stale/unverifiable state
    if (url.pathname === "/health") {
      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method Not Allowed" }), {
          status: 405,
          headers: { "Content-Type": "application/json", Allow: "GET" },
        });
      }

      try {
        validateConfig(env);
      } catch (cfgErr: any) {
        return new Response(
          JSON.stringify({
            status: "unhealthy",
            ready: false,
            service: "carrier-hound-ingest-watchdog",
            issue: cfgErr?.message || String(cfgErr),
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      try {
        const inspection = await inspectIngestionStatus(env);
        if (!inspection.healthy) {
          return new Response(
            JSON.stringify({
              status: "not_ready",
              ready: false,
              service: "carrier-hound-ingest-watchdog",
              reason: inspection.reason,
              staleCohorts: inspection.staleCohorts,
              failedCohorts: inspection.failedCohorts,
              activeRun: inspection.activeRun,
              cohorts: inspection.cohorts,
            }),
            {
              status: 503,
              headers: { "Content-Type": "application/json" },
            }
          );
        }

        return new Response(
          JSON.stringify({
            status: "healthy",
            ready: true,
            service: "carrier-hound-ingest-watchdog",
            cohorts: inspection.cohorts,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      } catch (inspErr: any) {
        return new Response(
          JSON.stringify({
            status: "unhealthy",
            ready: false,
            service: "carrier-hound-ingest-watchdog",
            issue: `Ingestion state unverifiable: ${inspErr?.message || String(inspErr)}`,
          }),
          {
            status: 503,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }

    // 2. Genuinely read-only check / inspect endpoint (GET only)
    if (url.pathname === "/check" || url.pathname === "/inspect") {
      if (request.method !== "GET") {
        return new Response(JSON.stringify({ error: "Method Not Allowed. Inspection is strictly read-only GET." }), {
          status: 405,
          headers: { "Content-Type": "application/json", Allow: "GET" },
        });
      }

      try {
        const inspection = await inspectIngestionStatus(env);
        return new Response(
          JSON.stringify({
            success: true,
            readOnly: true,
            inspection,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            error: err?.message || String(err),
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }

    // 3. Manual dispatch endpoint: requires authenticated POST with DISPATCH_SECRET
    if (url.pathname === "/dispatch") {
      if (request.method !== "POST") {
        return new Response(JSON.stringify({ error: "Method Not Allowed. Manual dispatch requires POST." }), {
          status: 405,
          headers: { "Content-Type": "application/json", Allow: "POST" },
        });
      }

      const dispatchSecret = env.DISPATCH_SECRET?.trim();
      const authHeader = request.headers.get("Authorization")?.trim();

      if (!dispatchSecret || authHeader !== `Bearer ${dispatchSecret}`) {
        return new Response(
          JSON.stringify({
            error: "Unauthorized: explicit DISPATCH_SECRET Bearer token required for manual dispatch",
          }),
          {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      try {
        const result = await checkAndReconcileIngestion(env);
        return new Response(
          JSON.stringify({
            success: true,
            result,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            error: err?.message || String(err),
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }
        );
      }
    }

    return new Response(JSON.stringify({ error: "Not Found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
};
