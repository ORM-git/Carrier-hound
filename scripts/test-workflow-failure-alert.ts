/**
 * Offline unit & behavioral test suite for cron failure visibility alert logic.
 *
 * Requirements (Sheet row "Alerts"):
 * - Decision logic: workflow allowlist, dedupe key format, message shape.
 * - Sentry captureMessage path (DSN-gated, fail-open).
 * - GitHub issue creation & daily deduplication.
 * - Fully offline: fixtures and mocked dependencies, zero live network calls.
 *
 * Run: npx tsx scripts/test-workflow-failure-alert.ts
 */

import { readFileSync, existsSync } from "fs";
import { join } from "path";
import {
  isScheduledCronWorkflow,
  SCHEDULED_CRON_WORKFLOWS,
  formatCronAlertDate,
  buildCronFailureDedupeKey,
  buildSentryAlertMessage,
  buildIssuePayload,
  processWorkflowAlert,
  parseCronFailureTitle,
  planCronFailureSweep,
  issueFailureAt,
  WorkflowRunEvent,
  ExistingIssueSummary,
  CompletedRun,
} from "./lib/workflow-failure-alert";

let passed = 0;
let failed = 0;

function check(cond: boolean, label: string): void {
  if (cond) {
    console.log(`PASS: ${label}`);
    passed += 1;
  } else {
    console.error(`FAIL: ${label}`);
    failed += 1;
  }
}

console.log("================================================================================");
console.log("CRON WORKFLOW FAILURE VISIBILITY & ALERT TEST SUITE (OFFLINE)");
console.log("================================================================================\n");

// --- 1. Allowlist Tests ---
console.log("1. Scheduled Cron Allowlist Tests");
check(isScheduledCronWorkflow("Weekly Retention Purge Cron"), "retention purge cron is allowlisted");
check(!isScheduledCronWorkflow("Daily Early-Access Signup Digest Cron"), "the retired early-access digest name is not allowlisted - no workflow carries it");
check(isScheduledCronWorkflow("Source Health Monitoring"), "source health monitoring is allowlisted");
check(isScheduledCronWorkflow("Weekly Database Reconciliation Audit"), "weekly database reconciliation audit is allowlisted");
check(isScheduledCronWorkflow("Scaled Job Ingestion & Cleanup Pipeline"), "scaled job ingestion pipeline is allowlisted");
check(isScheduledCronWorkflow("Python Job Ingestion (every 6 hours)"), "python job ingestion cron is allowlisted");
check(!isScheduledCronWorkflow("Python Job Ingestion (every 4 hours)"), "the retired '(every 4 hours)' name is not allowlisted - no workflow carries it");
check(!isScheduledCronWorkflow("enrich-worker"), "enrich-worker is no longer allowlisted - its schedule was paused on 24 Dec 2026 and it is dispatch-only");
check(isScheduledCronWorkflow("Corpus Cleanup (daily)"), "corpus cleanup is allowlisted");
check(isScheduledCronWorkflow("Deploy Drift Check"), "deploy drift check is allowlisted");
check(isScheduledCronWorkflow("daily candidate matching & digest cron"), "case-insensitive allowlist matching works");
// 21 since 26 Dec: "Job Function Facet Snapshot Refresh" gained a */30 backstop schedule and was registered here
// in the same PR, because a cron whose whole job is noticing that a refresh stopped happening cannot fail silently.
// The count is pinned so a scheduled workflow cannot be added without being watched; when this number changes, the
// entry that changed it belongs in this comment.
check(SCHEDULED_CRON_WORKFLOWS.length === 21, `all 21 scheduled cron workflows are cataloged (found ${SCHEDULED_CRON_WORKFLOWS.length})`);

// Non-cron workflows must be excluded
check(!isScheduledCronWorkflow("Continuous Integration (Build, Lint & Test)"), "CI workflow is excluded");
check(!isScheduledCronWorkflow("ATS Board Ingestion (Dry-Run / Manual Dispatch)"), "manual dispatch workflow is excluded");
check(!isScheduledCronWorkflow(""), "empty workflow name is rejected");
check(!isScheduledCronWorkflow(null as unknown as string), "null workflow name is rejected");

// --- 2. Dedupe Key Formatting Tests ---
console.log("\n2. Dedupe Key & Title Format Tests");
const key1 = buildCronFailureDedupeKey("Weekly Retention Purge Cron", "2026-11-08T19:30:00Z");
check(key1 === "Cron failure: Weekly Retention Purge Cron 2026-11-08", `retention dedupe key exact match: "${key1}"`);

const key2 = buildCronFailureDedupeKey("Daily Early-Access Signup Digest Cron", "2026-11-09T18:00:00.000Z");
check(key2 === "Cron failure: Daily Early-Access Signup Digest Cron 2026-11-09", `early access dedupe key exact match: "${key2}"`);

check(formatCronAlertDate("2026-11-08T23:59:59Z") === "2026-11-08", "formatCronAlertDate extracts YYYY-MM-DD from ISO string");
check(formatCronAlertDate("invalid-date").length === 10, "formatCronAlertDate falls back to today on invalid date");

// --- 3. Message Shape Tests ---
console.log("\n3. Sentry Alert Message Shape Tests");
const sampleEvent: WorkflowRunEvent = {
  workflowName: "Weekly Retention Purge Cron",
  conclusion: "failure",
  runUrl: "https://github.com/ORM-git/Carrier-hound/actions/runs/12345678",
  runId: 12345678,
  createdAt: "2026-11-08T19:30:00Z",
  repository: "ORM-git/Carrier-hound",
};

const sentryShape = buildSentryAlertMessage(sampleEvent);
check(sentryShape.cronTag === "weekly-retention-purge-cron", `cron tag slugified: "${sentryShape.cronTag}"`);
check(sentryShape.message.includes("Weekly Retention Purge Cron"), "sentry message names the failed workflow");
check(sentryShape.message.includes("12345678"), "sentry message includes the run ID");
check(sentryShape.extra.runUrl === sampleEvent.runUrl, "sentry extra includes exact runUrl");
check(sentryShape.extra.runConclusion === "failure", "sentry extra includes conclusion");
check(sentryShape.extra.createdAt === "2026-11-08T19:30:00Z", "sentry extra includes timestamp");

// --- 4. Issue Payload & Deduplication Tests ---
console.log("\n4. GitHub Issue Payload & Daily Dedupe Tests");
const createPayload = buildIssuePayload(sampleEvent, null);
check(createPayload.action === "create", "initial failure generates 'create' action");
check(createPayload.title === "Cron failure: Weekly Retention Purge Cron 2026-11-08", "issue title matches daily dedupe key");
check(createPayload.body.includes(sampleEvent.runUrl), "issue body includes the run URL");
check(createPayload.body.includes("Weekly Retention Purge Cron"), "issue body includes workflow name");
check(createPayload.body.includes("**Failures today**: 1"), "first failure of the day reports one failure");
check(createPayload.body.includes("Last error**: _not captured_"), "a failure with no readable error says so rather than inventing one");

const summarisedEvent: WorkflowRunEvent = {
  ...sampleEvent,
  failureSummary: 'job "enrich" failed at step "Run the worker": Process completed with exit code 4.',
};
const summarisedPayload = buildIssuePayload(summarisedEvent, null);
check(summarisedPayload.body.includes("Process completed with exit code 4."), "issue body carries the last error when the caller read one");
check(summarisedPayload.body.includes('job "enrich" failed at step "Run the worker"'), "issue body names the failing job and step");

const existingIssue: ExistingIssueSummary = {
  id: 999,
  number: 42,
  title: "Cron failure: Weekly Retention Purge Cron 2026-11-08",
  body: createPayload.body,
};

const secondFailureEvent: WorkflowRunEvent = {
  ...sampleEvent,
  runId: 12349999,
  runUrl: "https://github.com/ORM-git/Carrier-hound/actions/runs/12349999",
  createdAt: "2026-11-08T21:00:00Z",
  failureSummary: 'job "retention" failed at step "Purge": statement timeout',
};

const updatePayload = buildIssuePayload(secondFailureEvent, existingIssue);
check(updatePayload.action === "update", "subsequent failure on same day generates 'update' action");
check(updatePayload.issueNumber === 42, "update targets existing issue number");
check(updatePayload.body.includes("https://github.com/ORM-git/Carrier-hound/actions/runs/12349999"), "update carries the newest run URL");
check(updatePayload.body.includes("**Failures today**: 2"), "second failure of the day reports two failures");
check(updatePayload.body.includes("statement timeout"), "update carries the newest error");
check(!updatePayload.body.includes("_not captured_"), "the newest error replaces the placeholder, it does not stack beside it");
check(updatePayload.body.includes(sampleEvent.runUrl), "update keeps the earlier run URL in the day's list");

// A day of repeated failures grows the count, not the body: the run list is capped.
let rollingBody = updatePayload.body;
for (let i = 0; i < 20; i += 1) {
  const nextEvent: WorkflowRunEvent = {
    ...sampleEvent,
    runId: 12400000 + i,
    runUrl: `https://github.com/ORM-git/Carrier-hound/actions/runs/${12400000 + i}`,
    createdAt: "2026-11-08T22:00:00Z",
  };
  rollingBody = buildIssuePayload(nextEvent, { ...existingIssue, body: rollingBody }).body;
}
check(rollingBody.includes("**Failures today**: 22"), "the count keeps rising across a day of failures");
const rollingUrls = new Set(rollingBody.match(/https:\/\/github\.com\/[^\s")\]]*\/actions\/runs\/\d+/g) || []);
check(rollingUrls.size === 10, `the body holds ten distinct run URLs, not twenty-two (found ${rollingUrls.size})`);

// If identical run URL is reprocessed, it is not listed twice.
const duplicatePayload = buildIssuePayload(sampleEvent, existingIssue);
const duplicateUrls = new Set(duplicatePayload.body.match(/https:\/\/github\.com\/[^\s")\]]*\/actions\/runs\/\d+/g) || []);
check(duplicateUrls.size === 1, `duplicate run URL appears once in the body (found ${duplicateUrls.size})`);
const duplicateBullets = duplicatePayload.body.split("\n").filter((line) => line.startsWith("- http")).length;
check(duplicateBullets === 0, `a repeated run URL is not added to the earlier-failures list (found ${duplicateBullets})`);

// --- 5. Decision Runner Integration Tests ---
console.log("\n5. Decision Runner (processWorkflowAlert) Behavioral Tests");
async function runBehavioralTests(): Promise<void> {
  let sentryCalls: Array<{ cron: string; msg: string; extra?: any }> = [];
  let createdIssues: Array<{ title: string; body: string }> = [];
  let updatedIssues: Array<{ num: number; body: string }> = [];

  const mockDeps = {
    // Past the dated hold, so these cases exercise the ordinary dispatch path.
    now: () => new Date("2027-01-05T00:00:00Z"),
    sendSentryAlert: async (cron: string, msg: string, extra?: any) => {
      sentryCalls.push({ cron, msg, extra });
    },
    findExistingIssue: async (title: string) => {
      const match = createdIssues.find((i) => i.title === title);
      return match ? { number: 101, title: match.title, body: match.body } : null;
    },
    createIssue: async (title: string, body: string) => {
      createdIssues.push({ title, body });
      return { number: 101 };
    },
    updateIssue: async (num: number, body: string) => {
      // Mirror the real alerter: the issue's body is what the next failure reads the day's count from.
      const target = createdIssues[0];
      if (target) target.body = body;
      updatedIssues.push({ num, body });
      return { number: num };
    },
  };

  // Case A: Successful run should be ignored
  const successRes = await processWorkflowAlert(
    { ...sampleEvent, conclusion: "success" },
    mockDeps
  );
  check(!successRes.eligible, "success conclusion is marked not eligible");
  check(successRes.issueAction === "none", "no issue action on success");
  check(sentryCalls.length === 0, "no sentry alert sent on success");

  // Case B: Non-allowlisted workflow should be ignored
  const nonCronRes = await processWorkflowAlert(
    { ...sampleEvent, workflowName: "Continuous Integration (Build, Lint & Test)", conclusion: "failure" },
    mockDeps
  );
  check(!nonCronRes.eligible, "non-cron workflow is marked not eligible");
  check(nonCronRes.issueAction === "none", "no issue action for non-cron");

  // Case C: Retention cron failure on 8 Nov -> should alert and create issue
  const retentionRes = await processWorkflowAlert(sampleEvent, mockDeps);
  check(retentionRes.eligible, "retention failure is eligible");
  check(retentionRes.sentryDispatched, "sentry alert was dispatched");
  check(retentionRes.issueAction === "created", "initial issue was created");
  check(sentryCalls.length === 1, "sentry called once");
  check(createdIssues.length === 1, "issue created once");

  // Case D: Second failure on same day -> updates the issue, sends no second message
  const secondRes = await processWorkflowAlert(secondFailureEvent, mockDeps);
  check(secondRes.eligible, "second retention failure is eligible");
  check(!secondRes.sentryDispatched, "no second message for the same workflow on the same day");
  check(secondRes.issueAction === "updated", "second failure updated existing issue");
  check(secondRes.failuresToday === 2, "second failure reports a count of two");
  check(createdIssues.length === 1, "no duplicate issue created");
  check(updatedIssues.length === 1, "existing issue updated");
  check(updatedIssues[0].body.includes("**Failures today**: 2"), "the update carries the day's count");
  check(sentryCalls.length === 1, "still exactly one message for the day");

  // Case D2: a third failure keeps counting without another message
  const thirdRes = await processWorkflowAlert(
    { ...sampleEvent, runId: 12350000, runUrl: "https://github.com/ORM-git/Carrier-hound/actions/runs/12350000", createdAt: "2026-11-08T23:30:00Z" },
    mockDeps
  );
  check(thirdRes.failuresToday === 3, "third failure reports a count of three");
  check(!thirdRes.sentryDispatched, "third failure sends no message either");
  check(sentryCalls.length === 1, "one message for three failures on the day");

  // Case D3: the next day starts a new issue and a new message
  const nextDayRes = await processWorkflowAlert(
    { ...sampleEvent, runId: 12360000, runUrl: "https://github.com/ORM-git/Carrier-hound/actions/runs/12360000", createdAt: "2026-11-09T02:00:00Z" },
    mockDeps
  );
  check(nextDayRes.issueAction === "created", "a new day creates a new issue");
  check(nextDayRes.sentryDispatched, "a new day is a first failure again, so it sends a message");
  check(sentryCalls.length === 2, "two messages across two days");

  // Case D4: while the dated hold is in force, the record is written and the message is held
  const heldSentryCalls: string[] = [];
  const heldIssueBodies: string[] = [];
  const heldDeps = {
    now: () => new Date("2026-12-24T00:30:00Z"),
    sendSentryAlert: async (cron: string) => {
      heldSentryCalls.push(cron);
    },
    findExistingIssue: async () => null,
    createIssue: async (_title: string, body: string) => {
      heldIssueBodies.push(body);
      return { number: 202 };
    },
    updateIssue: async (num: number, body: string) => {
      heldIssueBodies.push(body);
      return { number: num };
    },
  };
  const heldRes = await processWorkflowAlert(
    { ...sampleEvent, workflowName: "Source Health Monitoring", runId: 12370000, runUrl: "https://github.com/ORM-git/Carrier-hound/actions/runs/12370000", createdAt: "2026-12-24T00:20:00Z" },
    heldDeps
  );
  check(heldRes.eligible, "a failure during the hold is still eligible");
  check(!heldRes.sentryDispatched, "no message is dispatched during the hold");
  check(heldSentryCalls.length === 0, "the hold sends nothing to Sentry");
  check(heldRes.issueAction === "created", "the issue is still created during the hold, so the failure is on the record");
  check(heldRes.messageHeldUntil === "2026-12-27T00:00:00Z", `the result names when the message becomes sendable (got ${heldRes.messageHeldUntil})`);
  check(heldIssueBodies[0]?.includes("held until 2026-12-27"), "the issue says the message was held, and until when");

  // Case E: Fail-open on Sentry error
  const failingSentryDeps = {
    ...mockDeps,
    sendSentryAlert: async () => {
      throw new Error("Sentry network timeout");
    },
  };
  const failOpenRes = await processWorkflowAlert(
    { ...sampleEvent, createdAt: "2026-11-12T00:00:00Z" },
    failingSentryDeps
  );
  check(failOpenRes.eligible, "fail-open run completes without throwing");
  check(!failOpenRes.sentryDispatched, "sentry dispatch failure recorded gracefully");

  // --- 6. Workflow YAML Static Validation ---
  console.log("\n6. Workflow YAML Static Validation");
  const yamlPath = join(".github", "workflows", "workflow-failure-alert.yml");
  check(existsSync(yamlPath), "workflow-failure-alert.yml exists");
  const yamlContent = readFileSync(yamlPath, "utf8");
  check(yamlContent.includes("workflow_run:"), "workflow triggers on workflow_run");
  check(yamlContent.includes("types:\n      - completed"), "workflow triggers on completed event");
  check(yamlContent.includes("Weekly Retention Purge Cron"), "workflow monitors Weekly Retention Purge Cron");
  check(yamlContent.includes("Daily Early-Access Signup Digest Cron"), "workflow monitors Daily Early-Access Signup Digest Cron");
  check(yamlContent.includes("Scaled Job Ingestion & Cleanup Pipeline"), "workflow monitors Scaled Job Ingestion & Cleanup Pipeline");
  check(yamlContent.includes("Source Health Monitoring"), "workflow monitors Source Health Monitoring");
  check(yamlContent.includes("schedule:"), "workflow also runs the scheduled sweep");
  check(
    yamlContent.includes("github.event_name == 'schedule' || github.event.workflow_run.conclusion == 'failure'"),
    "workflow runs on a failure or on the scheduled sweep, and on nothing else"
  );
  check(yamlContent.includes("issues: write"), "workflow requests issues: write permission");
  check(yamlContent.includes("npx tsx scripts/workflow-failure-alert.ts"), "workflow executes scripts/workflow-failure-alert.ts");

  // --- 7. Negative Control Verification ---
  console.log("\n7. Negative Control Verification");
  const wrongKey = buildCronFailureDedupeKey("Weekly Retention Purge Cron", "2026-11-08T19:30:00Z");
  const expectedKey = "Cron failure: Weekly Retention Purge Cron 2026-11-08";
  check(wrongKey === expectedKey, "key matches expectation");
  const negativeControlCheck = wrongKey === "Cron failure: Weekly Retention Purge Cron 2026-11-09";
  check(!negativeControlCheck, "negative control: wrong date correctly evaluated as false");

  // --- 8. Daily sweep (27 Dec 2026) ---
  console.log("\n8. Cron Failure Sweep Tests");
  check(
    parseCronFailureTitle("Cron failure: Source Health Monitoring 2026-12-26")?.workflowName === "Source Health Monitoring",
    "sweep parses the workflow name out of a cron-failure title"
  );
  check(
    parseCronFailureTitle("Cron failure: Source Health Monitoring 2026-12-26")?.date === "2026-12-26",
    "sweep parses the date out of a cron-failure title"
  );
  check(
    parseCronFailureTitle("Cron Failure Visibility Alert fires on every PR push, so it is noise by construction") === null,
    "sweep leaves alone a title that is not a cron-failure issue"
  );
  check(parseCronFailureTitle("Cron failure: Source Health Monitoring") === null, "sweep leaves alone a title with no date");

  const failureLine = "- **Last failure**: 2026-12-26T10:00:00Z - https://example/run";
  const sweepIssues = [
    { number: 1, title: "Cron failure: Recovered Cron 2026-12-26", body: failureLine },
    { number: 2, title: "Cron failure: Failing Cron 2026-12-26", body: failureLine },
    { number: 3, title: "Cron failure: Cancelled Cron 2026-12-26", body: failureLine },
    { number: 4, title: "Cron failure: Vanished Cron 2026-12-26", body: failureLine },
    { number: 5, title: "Cron failure: Silent Cron 2026-12-26", body: failureLine },
    { number: 6, title: "Cron failure: Relapsed Cron 2026-12-26", body: failureLine },
  ];
  const sweepRuns = new Map<string, CompletedRun[]>([
    // Succeeded after the failure the issue names.
    [
      "Recovered Cron",
      [
        { createdAt: "2026-12-27T02:17:53Z", conclusion: "success" },
        { createdAt: "2026-12-26T09:00:00Z", conclusion: "failure" },
      ],
    ],
    // Still failing.
    ["Failing Cron", [{ createdAt: "2026-12-27T04:00:00Z", conclusion: "failure" }]],
    // The Security & Secret Scanning shape on 27 Dec: success at 04:13:05Z, then a concurrency cancellation at
    // 04:22:19Z. The cancellation is not a verdict and must not un-recover the success underneath it.
    [
      "Cancelled Cron",
      [
        { createdAt: "2026-12-27T04:22:19Z", conclusion: "cancelled" },
        { createdAt: "2026-12-27T04:13:05Z", conclusion: "success" },
      ],
    ],
    // A name no workflow carries any more: no completed run, so no verdict.
    ["Vanished Cron", []],
    // Only cancellations, no verdict at all.
    ["Silent Cron", [{ createdAt: "2026-12-26T12:00:00Z", conclusion: "cancelled" }]],
    // Recovered, then failed again: the condition is true again, so the issue stays open.
    [
      "Relapsed Cron",
      [
        { createdAt: "2026-12-26T20:00:00Z", conclusion: "failure" },
        { createdAt: "2026-12-26T15:00:00Z", conclusion: "success" },
      ],
    ],
  ]);
  const sweepPlan = planCronFailureSweep(sweepIssues, sweepRuns);
  check(
    sweepPlan.close.length === 2 && sweepPlan.close.some((c) => c.number === 1) && sweepPlan.close.some((c) => c.number === 3),
    "a success after the failure closes it, and an intervening cancellation does not undo that"
  );
  check(
    (sweepPlan.close.find((c) => c.number === 3)?.evidence || "").includes("2026-12-27T04:13:05Z"),
    "the close comment names the run that proves it recovered"
  );
  check(
    sweepPlan.keep.some((kept) => kept.number === 2 && /failed/.test(kept.reason)),
    "a newest verdict that failed keeps the issue and says why"
  );
  check(
    sweepPlan.keep.some((kept) => kept.number === 4 && /no completed run/.test(kept.reason)),
    "a workflow that no longer exists keeps its issue - no verdict is not recovery"
  );
  check(
    sweepPlan.keep.some((kept) => kept.number === 5 && /reached a verdict/.test(kept.reason)),
    "a workflow with only cancellations keeps its issue - a cancellation is not a verdict"
  );
  check(
    sweepPlan.keep.some((kept) => kept.number === 6 && /failed/.test(kept.reason)),
    "a workflow that recovered and then failed again keeps its issue"
  );
  check(
    sweepPlan.close.length + sweepPlan.keep.length === sweepIssues.length,
    "every parsed issue is either closed or kept, and none is silently dropped"
  );
  check(
    issueFailureAt("Cron failure: X Cron 2026-12-26", "- **Last failure**: 2026-12-26T18:02:23.974Z - url") ===
      "2026-12-26T18:02:23.974Z",
    "the issue's own last-failure timestamp is the boundary, not the title's date"
  );
  check(
    issueFailureAt("Cron failure: X Cron 2026-12-26", undefined) === "2026-12-26T23:59:59Z",
    "an issue with no body falls back to the end of the day its title names"
  );
}

runBehavioralTests()
  .then(() => {
    console.log(`\n================================================================================`);
    console.log(`RESULTS: ${passed} passed, ${failed} failed`);
    console.log(`================================================================================`);
    if (failed > 0) process.exit(1);
  })
  .catch((err) => {
    console.error("Fatal test error:", err);
    process.exit(1);
  });
