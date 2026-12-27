/**
 * Decision logic and payload builders for cron workflow failure alerts.
 *
 * Sheet row "Alerts":
 * - Triggers on failure conclusion for scheduled cron workflows.
 * - Sends one Sentry captureMessage per failing workflow per day, on that workflow's first failure of the day,
 *   through the existing DSN-gated, fail-open path. A workflow that fails every half hour is one message a day,
 *   not forty-eight; the later failures still land, on the day's issue, where a reader can see the count.
 * - Creates or updates one deduped GitHub issue per workflow per day
 *   ("Cron failure: <workflow> <date>") carrying the day's failure count and the last error.
 */

import { reportCronFailureMessage } from "./cron-sentry";

export interface WorkflowRunEvent {
  workflowName: string;
  conclusion: string;
  runUrl: string;
  runId: string | number;
  createdAt: string;
  repository?: string;
  /** The failing job/step and the last error line, when the caller could read them from the run. */
  failureSummary?: string;
}

export interface ExistingIssueSummary {
  id?: number;
  number: number;
  title: string;
  body: string;
  state?: string;
}

export interface WorkflowAlertDeps {
  sendSentryAlert?: (cronName: string, message: string, extra?: Record<string, unknown>) => Promise<void>;
  findExistingIssue?: (title: string) => Promise<ExistingIssueSummary | null>;
  createIssue?: (title: string, body: string) => Promise<{ number: number }>;
  updateIssue?: (issueNumber: number, body: string) => Promise<{ number: number }>;
  /** Injected clock, so the quiet window below is testable without waiting for a date. */
  now?: () => Date;
}

/**
 * While the owner is away, an alert becomes a record and not a message.
 *
 * The allowlist fix on 23 Dec switched the alert path on for ten workflows that had never been able to raise one. The
 * owner is on exam leave until 27 Dec, so a workflow that fails every half hour would mail him repeatedly on a holiday.
 * The issue is still created and updated - that is how the failure reaches the agent watching the repo - but nothing is
 * dispatched to Sentry until this instant passes. Remove this constant when it has passed; it is a dated hold, not a
 * policy.
 */
export const ALERT_MESSAGE_HOLD_UNTIL = "2026-12-27T00:00:00Z";

export interface WorkflowAlertResult {
  eligible: boolean;
  skippedReason?: string;
  sentryDispatched: boolean;
  issueAction: "created" | "updated" | "none";
  dedupeKey: string;
  issueTitle: string;
  /** How many times this workflow has failed today, including this one. */
  failuresToday?: number;
  /** Set when the message was held back rather than sent, with the instant it becomes sendable again. */
  messageHeldUntil?: string;
}

/**
 * Scheduled cron workflows whose failures must be proactively surfaced.
 *
 * This list is the runtime filter, so every name here has to be the name of a workflow that exists. A rename silently
 * drops a pipeline out of the alerts: the python ingest became "(every 6 hours)" on 12 Dec while this list still said
 * "(every 4 hours)", so every red python run that morning was silent, and on 23 Dec ten of the twenty-one scheduled
 * workflows were missing from here while the alert workflow's own trigger list watched them - enrich-worker failed
 * all six of its scheduled runs and nothing was raised. `cronFailureAlertCoverage.test.ts` fails when a name here has
 * no workflow file, and when a scheduled workflow is missing from here.
 */
export const SCHEDULED_CRON_WORKFLOWS: readonly string[] = Object.freeze([
  "Weekly Retention Purge Cron",
  "Daily Candidate Matching & Digest Cron",
  "Dunning Outbox Dispatch Cron",
  "Capacity Headroom Report",
  "Read-only DB Health Probe",
  "Inbound Reply Poll",
  "Corpus Cleanup (daily)",
  "Scaled Job Ingestion & Cleanup Pipeline",
  "Python Job Ingestion (every 6 hours)",
  "Plan Regression",
  "Security & Secret Scanning",
  "Source Health Monitoring",
  "Weekly Database Reconciliation Audit",
  "Radar Aggregate Refresh",
  "Job Function Facet Snapshot Refresh",
  "Company Logo Repair (gated)",
  "OSS License Guard",
  "Job description backfill",
  "Dead link expiry (404/410 only)",
  "Deploy Drift Check",
  "Scheduler probe (throwaway)",
]);

/** Check whether a workflow name matches the scheduled cron allowlist (case-insensitive). */
export function isScheduledCronWorkflow(workflowName: string): boolean {
  if (!workflowName || typeof workflowName !== "string") return false;
  const target = workflowName.trim().toLowerCase();
  return SCHEDULED_CRON_WORKFLOWS.some((w) => w.toLowerCase() === target);
}

/** Format YYYY-MM-DD from an ISO string, Date object, or epoch number. */
export function formatCronAlertDate(dateInput: string | Date | number): string {
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) {
      return new Date().toISOString().slice(0, 10);
    }
    return d.toISOString().slice(0, 10);
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Build the exact dedupe key / issue title:
 * "Cron failure: <workflow> <date>"
 */
export function buildCronFailureDedupeKey(workflowName: string, dateInput: string | Date | number): string {
  const safeName = (workflowName || "Unknown Workflow").trim();
  const dateStr = formatCronAlertDate(dateInput);
  return `Cron failure: ${safeName} ${dateStr}`;
}

/**
 * Build the Sentry captureMessage payload and metadata.
 */
export function buildSentryAlertMessage(event: WorkflowRunEvent): {
  cronTag: string;
  message: string;
  extra: Record<string, unknown>;
} {
  const cronTag = event.workflowName.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "");
  const message = `Cron workflow failure: ${event.workflowName} (run ${event.runId})`;
  const extra: Record<string, unknown> = {
    workflowName: event.workflowName,
    runConclusion: event.conclusion,
    runUrl: event.runUrl,
    runId: event.runId,
    createdAt: event.createdAt,
    repository: event.repository || "ORM-git/Carrier-hound",
  };
  return { cronTag, message, extra };
}

/**
 * Machine-readable state carried inside the issue body, so the day's count survives across runs without a database.
 * An issue created before this existed has no marker; it counts as one failure, which is what it is.
 */
const ALERT_STATE_MARKER = /<!--\s*cron-alert:\s*(\{[\s\S]*?\})\s*-->/;

/** Most recent run URLs kept on the issue; a workflow failing every half hour would otherwise grow it without bound. */
const MAX_RUNS_LISTED = 10;

export interface CronAlertState {
  failures: number;
  runs: string[];
}

function readAlertState(body: string | undefined): CronAlertState {
  const text = body || "";
  const match = ALERT_STATE_MARKER.exec(text);
  if (!match) {
    return { failures: text.includes("### Cron Workflow Failure Alert") ? 1 : 0, runs: [] };
  }
  try {
    const parsed = JSON.parse(match[1]) as Partial<CronAlertState>;
    return {
      failures: typeof parsed.failures === "number" && parsed.failures > 0 ? Math.floor(parsed.failures) : 1,
      runs: Array.isArray(parsed.runs) ? parsed.runs.filter((r): r is string => typeof r === "string") : [],
    };
  } catch {
    return { failures: 1, runs: [] };
  }
}

function renderIssueBody(event: WorkflowRunEvent, state: CronAlertState, heldUntil?: string): string {
  const error = (event.failureSummary || "").trim();
  const earlier = state.runs.filter((url) => url !== event.runUrl);
  const lines = [
    `### Cron Workflow Failure Alert`,
    ``,
    `- **Workflow**: \`${event.workflowName}\``,
    `- **Failures today**: ${state.failures}`,
    `- **Last failure**: ${event.createdAt} - ${event.runUrl}`,
    `- **Last error**: ${error || "_not captured_"}`,
  ];
  if (heldUntil) {
    lines.push(`- **Message**: held until ${heldUntil} (the owner is away); this issue is the record until then.`);
  }
  if (earlier.length > 0) {
    lines.push(``, `Earlier failures today, most recent first:`, ...earlier.map((url) => `- ${url}`));
  }
  lines.push(
    ``,
    `*Automated by workflow-failure-alert.yml. One message per workflow per day; later failures update this issue.*`,
    ``,
    `<!-- cron-alert: ${JSON.stringify({ failures: state.failures, runs: state.runs })} -->`
  );
  return lines.join("\n");
}

/**
 * Build the issue create or update body.
 *
 * The count is the point: one issue per workflow per day, telling a reader how many times it failed and what the last
 * error was, instead of one issue (and one message) per failure.
 */
export function buildIssuePayload(
  event: WorkflowRunEvent,
  existingIssue?: ExistingIssueSummary | null,
  options: { heldUntil?: string } = {}
): { action: "create" | "update"; title: string; body: string; issueNumber?: number } {
  const title = buildCronFailureDedupeKey(event.workflowName, event.createdAt);
  const previous = readAlertState(existingIssue?.body);
  const state: CronAlertState = {
    failures: previous.failures + 1,
    runs: [event.runUrl, ...previous.runs.filter((url) => url !== event.runUrl)].slice(0, MAX_RUNS_LISTED),
  };
  const body = renderIssueBody(event, state, options.heldUntil);

  if (!existingIssue) {
    return { action: "create", title, body };
  }

  return { action: "update", title, body, issueNumber: existingIssue.number };
}

/**
 * Main decision runner for workflow_run completion events.
 * Fail-open by design: errors in alert dispatch never throw.
 */
export async function processWorkflowAlert(
  event: WorkflowRunEvent,
  deps: WorkflowAlertDeps = {}
): Promise<WorkflowAlertResult> {
  const dedupeKey = buildCronFailureDedupeKey(event.workflowName, event.createdAt);

  // 1. Filter: conclusion must be 'failure'
  if (event.conclusion !== "failure") {
    return {
      eligible: false,
      skippedReason: `Conclusion '${event.conclusion}' is not a failure`,
      sentryDispatched: false,
      issueAction: "none",
      dedupeKey,
      issueTitle: dedupeKey,
    };
  }

  // 2. Filter: workflow must be in the scheduled cron allowlist
  if (!isScheduledCronWorkflow(event.workflowName)) {
    return {
      eligible: false,
      skippedReason: `Workflow '${event.workflowName}' is not in the scheduled cron allowlist`,
      sentryDispatched: false,
      issueAction: "none",
      dedupeKey,
      issueTitle: dedupeKey,
    };
  }

  // 3. Read the day's issue first: whether it exists decides whether this is the day's first failure, and only the
  //    first one is worth a message. Fail-open: a failed lookup falls back to alerting, because a missed alert is
  //    worse than a duplicate one.
  let existing: ExistingIssueSummary | null = null;
  try {
    existing = deps.findExistingIssue ? await deps.findExistingIssue(dedupeKey) : null;
  } catch (err) {
    console.error(`[workflow-failure-alert] Could not read the day's issue (fail-open, alerting anyway):`, err);
    existing = null;
  }
  const previousFailures = existing ? readAlertState(existing.body).failures : 0;
  const failuresToday = previousFailures + 1;

  // 4. Dispatch Sentry captureMessage on the day's first failure only, and not at all while the dated hold is in force
  const now = deps.now ? deps.now() : new Date();
  const messageHeldUntil = now < new Date(ALERT_MESSAGE_HOLD_UNTIL) ? ALERT_MESSAGE_HOLD_UNTIL : undefined;
  let sentryDispatched = false;
  if (!existing && !messageHeldUntil) {
    try {
      const { cronTag, message, extra } = buildSentryAlertMessage(event);
      const sentryFn = deps.sendSentryAlert || reportCronFailureMessage;
      await sentryFn(cronTag, message, extra);
      sentryDispatched = true;
    } catch (err) {
      console.error(`[workflow-failure-alert] Sentry dispatch failed (fail-open):`, err);
    }
  }

  // 5. Create or update the day's deduped GitHub issue (fail-open)
  let issueAction: "created" | "updated" | "none" = "none";
  try {
    const payload = buildIssuePayload(event, existing, { heldUntil: messageHeldUntil });

    if (payload.action === "create" && deps.createIssue) {
      await deps.createIssue(payload.title, payload.body);
      issueAction = "created";
    } else if (payload.action === "update" && deps.updateIssue && payload.issueNumber) {
      await deps.updateIssue(payload.issueNumber, payload.body);
      issueAction = "updated";
    }
  } catch (err) {
    console.error(`[workflow-failure-alert] GitHub issue operation failed (fail-open):`, err);
  }

  return {
    eligible: true,
    sentryDispatched,
    issueAction,
    dedupeKey,
    issueTitle: dedupeKey,
    failuresToday,
    messageHeldUntil,
  };
}

/**
 * The daily sweep (27 Dec 2026): the pile, not the alert.
 *
 * One deduped issue per workflow per day is the right record - it carries that day's failure count and its last error -
 * but nothing ever closed one. 107 were open when this was written, about five a day were being added, and a record
 * that only grows stops being read within a week; then the one failure that matters arrives in a stream of a hundred
 * that did not.
 *
 * The sweep reads the open `Cron failure: <workflow> <date>` issues, asks each workflow for its latest completed run,
 * and closes a day's issue only when that run succeeded. The asymmetry is the point: closing an issue says "this
 * recovered", so it must never be written on a guess. No completed run is not recovery. A latest run that failed, was
 * cancelled, timed out or needs action is not recovery either. Only `success` closes; everything else leaves the issue
 * open and says why.
 */
export interface SweepIssue {
  number: number;
  title: string;
  workflowName: string;
  date: string;
}

/** A completed run of a workflow. Queued and in-progress runs are not a verdict and never reach here. */
export interface CompletedRun {
  createdAt: string;
  conclusion: string | null;
}

export interface CronFailureSweepPlan {
  close: Array<SweepIssue & { evidence: string }>;
  keep: Array<SweepIssue & { reason: string }>;
}

/** Parse `Cron failure: <workflow> <YYYY-MM-DD>`. A title that does not match is not ours and is left alone. */
export function parseCronFailureTitle(title: string): { workflowName: string; date: string } | null {
  const match = /^Cron failure: (.+) (\d{4}-\d{2}-\d{2})$/.exec(String(title).trim());
  if (!match) return null;
  return { workflowName: match[1], date: match[2] };
}

/**
 * Decide which open cron-failure issues describe a condition that is no longer true.
 *
 * `latestRunByWorkflow` holds the newest completed run per workflow name, or null when the workflow has no completed
 * run at all - including a name that no longer exists, which has no verdict rather than a clean bill of health.
 */
/**
 * The instant the issue says its workflow last failed.
 *
 * The body carries `- **Last failure**: <iso> - <url>`; a title-only fallback uses the end of the day the title names, so
 * an older issue with no body still gets a usable boundary rather than being closed on a guess.
 */
export function issueFailureAt(title: string, body: string | undefined): string | null {
  const fromBody = /\*\*Last failure\*\*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z)/.exec(String(body || ""));
  if (fromBody) return fromBody[1];
  const parsed = parseCronFailureTitle(title);
  return parsed ? `${parsed.date}T23:59:59Z` : null;
}

/** Conclusions that are a verdict about the workflow. A cancellation is not one: it says the run stopped, not how. */
const VERDICT_CONCLUSIONS = new Set(["success", "failure"]);

/**
 * Decide which open cron-failure issues describe a condition that is no longer true.
 *
 * The rule is "a completed run succeeded after the failure this issue names", not "the newest thing is green". An
 * intervening cancellation does not un-recover a workflow that succeeded - the sixteen Security & Secret Scanning
 * issues were exactly that shape on 27 Dec: success at 04:13:05Z, then a concurrency cancellation at 04:22:19Z - and
 * the question the issue asks is whether the condition is still true, not what the last run's status happened to be.
 *
 * The guard the other way is just as hard: no completed run at all is no verdict and never closes, and a run that
 * failed after the issue's last failure keeps it open, because that is the condition still being true.
 */
export function planCronFailureSweep(
  issues: Array<{ number: number; title: string; body?: string }>,
  completedRunsByWorkflow: Map<string, CompletedRun[]>
): CronFailureSweepPlan {
  const plan: CronFailureSweepPlan = { close: [], keep: [] };
  for (const issue of issues) {
    const parsed = parseCronFailureTitle(issue.title);
    if (!parsed) continue;
    const entry: SweepIssue = { number: issue.number, title: issue.title, ...parsed };
    const failureAt = issueFailureAt(issue.title, issue.body);
    const runs = completedRunsByWorkflow.get(parsed.workflowName) || [];
    if (runs.length === 0) {
      plan.keep.push({ ...entry, reason: "no completed run to judge" });
      continue;
    }
    // Newest first. Cancellations and other non-verdicts are skipped rather than read as an outcome.
    const verdict = runs.find((run) => VERDICT_CONCLUSIONS.has(String(run.conclusion)));
    if (!verdict) {
      plan.keep.push({
        ...entry,
        reason: `no completed run reached a verdict (newest was ${runs[0].conclusion ?? "without a conclusion"})`,
      });
      continue;
    }
    const verdictAt = Date.parse(verdict.createdAt);
    const failedAt = failureAt ? Date.parse(failureAt) : NaN;
    if (verdict.conclusion === "success" && Number.isFinite(verdictAt) && (!Number.isFinite(failedAt) || verdictAt > failedAt)) {
      plan.close.push({ ...entry, evidence: `it succeeded after that failure (run of ${verdict.createdAt})` });
      continue;
    }
    plan.keep.push({
      ...entry,
      reason:
        verdict.conclusion === "success"
          ? `the newest verdict (${verdict.createdAt}) succeeded but is not after the failure this issue names`
          : `the newest verdict (${verdict.createdAt}) failed`,
    });
  }
  return plan;
}
