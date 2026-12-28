/**
 * Decision logic and payload builders for cron workflow failure alerts.
 *
 * Sheet row "Alerts":
 * - Triggers on failure conclusion for scheduled cron workflows.
 * - Sends one Sentry captureMessage per failing workflow per day, on that workflow's first failure of the day,
 *   through the existing DSN-gated, fail-open path. A workflow that fails every half hour is one message a day,
 *   not forty-eight; the later failures still land, on the day's issue, where a reader can see the count.
 * - Keeps ONE rolling GitHub issue per workflow ("Cron failure: <workflow>"), opened on its first failure and closed on
 *   its next success, carrying the day's failure count and the last error. Until 28 Dec 2026 the issue title carried the
 *   date, so every day made a new issue and nothing ever closed one: 103 of the 111 ever created were closed by hand and
 *   the seven open ones each described a day that had passed.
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
  /** Resolves TRUE only when a configured client took the event. Void or false means nothing was delivered. */
  sendSentryAlert?: (cronName: string, message: string, extra?: Record<string, unknown>) => Promise<boolean | void>;
  findExistingIssue?: (title: string) => Promise<ExistingIssueSummary | null>;
  createIssue?: (title: string, body: string) => Promise<{ number: number }>;
  updateIssue?: (issueNumber: number, body: string) => Promise<{ number: number }>;
  /** Closes the rolling issue on the workflow's next success. */
  closeIssue?: (issueNumber: number) => Promise<void>;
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
  /** True when the message path was entered at all (not held, not deduped). Says nothing about delivery. */
  sentryAttempted: boolean;
  /** True only when a configured Sentry client took the event. With no DSN this is false while `sentryAttempted` is
   *  true, which is the state the old single flag reported as success (28 Dec 2026). */
  sentryDelivered: boolean;
  issueAction: "created" | "updated" | "closed" | "none";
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
 * The rolling issue's title: one per workflow, for ever. Not the dedupe key - the key still carries the date, because
 * "first failure of the day" is still the rule for the message.
 */
export function rollingIssueTitle(workflowName: string): string {
  const safeName = (workflowName || "Unknown Workflow").trim();
  return `Cron failure: ${safeName}`;
}

/**
 * Build the dedupe key for a workflow's failure on a given day:
 * "Cron failure: <workflow> <date>". Kept for the message decision and for readers of the old titles; it is no longer
 * an issue title.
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
  /** Failures on `date`, not lifetime: the rolling issue outlives the day it is counting. */
  failures: number;
  runs: string[];
  /** The day the count belongs to (YYYY-MM-DD). A body without one predates the rolling issue. */
  date?: string;
}

function readAlertState(body: string | undefined, today?: string): CronAlertState {
  const text = body || "";
  const match = ALERT_STATE_MARKER.exec(text);
  if (!match) {
    return { failures: text.includes("### Cron Workflow Failure Alert") ? 1 : 0, runs: [], ...(today ? { date: today } : {}) };
  }
  try {
    const parsed = JSON.parse(match[1]) as Partial<CronAlertState>;
    const storedDate = typeof parsed.date === "string" ? parsed.date : undefined;
    // A new day on the same issue is a first failure again: the message rule did not change when the issue stopped
    // being per-day, only the place the count lives.
    const stale = today !== undefined && storedDate !== undefined && storedDate !== today;
    if (stale) return { failures: 0, runs: [], date: today };
    return {
      failures: typeof parsed.failures === "number" && parsed.failures > 0 ? Math.floor(parsed.failures) : 1,
      runs: Array.isArray(parsed.runs) ? parsed.runs.filter((r): r is string => typeof r === "string") : [],
      ...(storedDate ? { date: storedDate } : today ? { date: today } : {}),
    };
  } catch {
    return { failures: 1, runs: [], ...(today ? { date: today } : {}) };
  }
}

function renderIssueBody(event: WorkflowRunEvent, state: CronAlertState, heldUntil?: string): string {
  const error = (event.failureSummary || "").trim();
  const earlier = state.runs.filter((url) => url !== event.runUrl);
  const lines = [
    `### Cron Workflow Failure Alert`,
    ``,
    `- **Workflow**: \`${event.workflowName}\``,
    `- **Day**: ${state.date ?? formatCronAlertDate(event.createdAt)}`,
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
    `*Automated by workflow-failure-alert.yml. One rolling issue per workflow: this one closes on the workflow's next success. One message per workflow per day; later failures update this issue.*`,
    ``,
    `<!-- cron-alert: ${JSON.stringify({ failures: state.failures, runs: state.runs, date: state.date ?? formatCronAlertDate(event.createdAt) })} -->`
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
  const title = rollingIssueTitle(event.workflowName);
  const today = formatCronAlertDate(event.createdAt);
  const previous = readAlertState(existingIssue?.body, today);
  const state: CronAlertState = {
    failures: previous.failures + 1,
    runs: [event.runUrl, ...previous.runs.filter((url) => url !== event.runUrl)].slice(0, MAX_RUNS_LISTED),
    date: today,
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
  const issueTitle = rollingIssueTitle(event.workflowName);
  // Neither flag claims delivery on its own: `sentryAttempted` says the path was entered, `sentryDelivered` says a
  // configured client took the event. The single flag this replaces was true whenever the call returned, so an alert
  // with no DSN was recorded as sent (28 Dec 2026).
  const noSentry = { sentryAttempted: false, sentryDelivered: false };

  // 1. Filter: only a failure opens or updates the issue, and only a success closes it. Anything else is not ours.
  if (event.conclusion !== "failure" && event.conclusion !== "success") {
    return {
      eligible: false,
      skippedReason: `Conclusion '${event.conclusion}' is neither a failure nor a success`,
      ...noSentry,
      issueAction: "none",
      dedupeKey,
      issueTitle,
    };
  }

  // 2. Filter: workflow must be in the scheduled cron allowlist
  if (!isScheduledCronWorkflow(event.workflowName)) {
    return {
      eligible: false,
      skippedReason: `Workflow '${event.workflowName}' is not in the scheduled cron allowlist`,
      ...noSentry,
      issueAction: "none",
      dedupeKey,
      issueTitle,
    };
  }

  // 3. A success closes the workflow's rolling issue, and sends nothing. This is the half the per-day title made
  //    impossible: an issue named for a date could never be closed by a later run, because the next run looked for a
  //    different name.
  if (event.conclusion === "success") {
    let closed: "closed" | "none" = "none";
    try {
      const existing = deps.findExistingIssue ? await deps.findExistingIssue(issueTitle) : null;
      if (existing && existing.state !== "closed" && deps.closeIssue) {
        await deps.closeIssue(existing.number);
        closed = "closed";
      }
    } catch (err) {
      console.error(`[workflow-failure-alert] Could not close the rolling issue (fail-open):`, err);
    }
    return { eligible: true, ...noSentry, issueAction: closed, dedupeKey, issueTitle };
  }

  // 4. Read the issue first: whether it exists decides whether this is the day's first failure, and only the first one
  //    is worth a message. Fail-open: a failed lookup falls back to alerting, because a missed alert is worse than a
  //    duplicate one.
  let existing: ExistingIssueSummary | null = null;
  try {
    existing = deps.findExistingIssue ? await deps.findExistingIssue(issueTitle) : null;
  } catch (err) {
    console.error(`[workflow-failure-alert] Could not read the workflow's issue (fail-open, alerting anyway):`, err);
    existing = null;
  }
  const today = formatCronAlertDate(event.createdAt);
  const previousFailures = readAlertState(existing?.body, today).failures;
  const failuresToday = previousFailures + 1;

  // 5. Dispatch Sentry captureMessage on the day's first failure only, and not at all while the dated hold is in force
  const now = deps.now ? deps.now() : new Date();
  const messageHeldUntil = now < new Date(ALERT_MESSAGE_HOLD_UNTIL) ? ALERT_MESSAGE_HOLD_UNTIL : undefined;
  let sentryAttempted = false;
  let sentryDelivered = false;
  if (previousFailures === 0 && !messageHeldUntil) {
    sentryAttempted = true;
    try {
      const { cronTag, message, extra } = buildSentryAlertMessage(event);
      const sentryFn = deps.sendSentryAlert || reportCronFailureMessage;
      // Only an explicit `true` means a configured client took it. `void` is what an unconfigured helper used to
      // return, and reading that as success is the defect this field exists to end.
      sentryDelivered = (await sentryFn(cronTag, message, extra)) === true;
    } catch (err) {
      console.error(`[workflow-failure-alert] Sentry dispatch failed (fail-open):`, err);
    }
  }

  // 6. Create or update the workflow's rolling issue (fail-open)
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
    sentryAttempted,
    sentryDelivered,
    issueAction,
    dedupeKey,
    issueTitle,
    failuresToday,
    messageHeldUntil,
  };
}
