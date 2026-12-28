/**
 * Entrypoint script for .github/workflows/workflow-failure-alert.yml
 *
 * Reads event metadata from environment variables passed by GitHub Actions,
 * invokes processWorkflowAlert, dispatches Sentry alert, and creates/updates
 * the daily deduped GitHub issue.
 */

import {
  processWorkflowAlert,
  ExistingIssueSummary,
  WorkflowRunEvent,
} from "./lib/workflow-failure-alert";

/**
 * Read what failed and why, from the run itself: the failing job and step, plus the last error line in that job's log.
 * Fail-open: an unreadable run leaves the summary undefined and the alert still goes out.
 */
async function fetchFailureSummary(
  repo: string,
  runId: string,
  headers: Record<string, string>
): Promise<string | undefined> {
  if (!runId) return undefined;
  try {
    const jobsRes = await fetch(`https://api.github.com/repos/${repo}/actions/runs/${runId}/jobs?per_page=20`, {
      headers,
    });
    if (!jobsRes.ok) return undefined;
    const payload = (await jobsRes.json()) as {
      jobs?: Array<{
        id: number;
        name: string;
        conclusion: string;
        steps?: Array<{ name: string; conclusion: string }>;
      }>;
    };
    const jobs = payload.jobs ?? [];
    const failedJob = jobs.find((job) => job.conclusion === "failure") ?? jobs[0];
    if (!failedJob) return undefined;

    const failedSteps = (failedJob.steps ?? []).filter((step) => step.conclusion === "failure").map((step) => step.name);
    const step = failedSteps[failedSteps.length - 1];
    const headline = step ? `job "${failedJob.name}" failed at step "${step}"` : `job "${failedJob.name}" failed`;
    const lastError = await fetchLastErrorLine(repo, failedJob.id, headers);
    return lastError ? `${headline}: ${lastError}` : headline;
  } catch (err) {
    console.error(`[workflow-failure-alert] Could not read the failure summary (fail-open):`, err);
    return undefined;
  }
}

/** The last line in a job's log that looks like an error, trimmed for an issue body. */
async function fetchLastErrorLine(
  repo: string,
  jobId: number,
  headers: Record<string, string>
): Promise<string | undefined> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`, {
      headers,
      redirect: "follow",
    });
    if (!res.ok) return undefined;
    const text = await res.text();
    const lines = text.split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].replace(/\u001b\[[0-9;]*m/g, "");
      if (!/##\[error\]|\bError:|\bERROR\b/.test(line)) continue;
      const cleaned = line
        .replace(/^\S*Z\s*/, "")
        .replace(/##\[error\]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned) return cleaned.slice(0, 300);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const workflowName = process.env.WORKFLOW_NAME || "";
  const conclusion = process.env.RUN_CONCLUSION || "failure";
  const runUrl = process.env.RUN_URL || "";
  const runId = process.env.RUN_ID || "";
  const createdAt = process.env.RUN_CREATED_AT || new Date().toISOString();
  const repo = process.env.GITHUB_REPOSITORY || "ORM-git/Carrier-hound";
  const token = process.env.GITHUB_TOKEN || "";

  console.log(`[workflow-failure-alert] Event received:`);
  console.log(`  Workflow:   ${workflowName}`);
  console.log(`  Conclusion: ${conclusion}`);
  console.log(`  Run URL:    ${runUrl}`);
  console.log(`  Run ID:     ${runId}`);
  console.log(`  Created At: ${createdAt}`);

  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "Carrier-hound-Cron-Failure-Alerter",
  };
  if (token) {
    headers.Authorization = `token ${token}`;
  }

  const failureSummary = await fetchFailureSummary(repo, String(runId), headers);
  if (failureSummary) {
    console.log(`[workflow-failure-alert] Failure summary: ${failureSummary}`);
  }

  const event: WorkflowRunEvent = {
    workflowName,
    conclusion,
    runUrl,
    runId,
    createdAt,
    repository: repo,
    failureSummary,
  };

  // The issue is now one per workflow and lives for as long as the workflow keeps failing, so it can be older than the
  // newest page of the repo's issues. The lookup filters to the alerter's own label and reads a hundred of them: a
  // rolling issue that has fallen out of the newest fifty would otherwise be missed and a duplicate created beside it.
  const findExistingIssue = async (title: string): Promise<ExistingIssueSummary | null> => {
    if (!token) return null;
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/issues?state=all&labels=cron-failure&per_page=100&sort=updated&direction=desc`,
        { headers }
      );
      if (!res.ok) return null;
      const issues = (await res.json()) as Array<{ number: number; title: string; body: string; state: string }>;
      const match = issues.find((i) => i.title === title);
      return match ? { number: match.number, title: match.title, body: match.body, state: match.state } : null;
    } catch (err) {
      console.error(`[workflow-failure-alert] Failed to query existing issues (fail-open):`, err);
      return null;
    }
  };

  const createIssue = async (title: string, body: string): Promise<{ number: number }> => {
    if (!token) return { number: 0 };
    const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        body,
        labels: ["cron-failure", "automated"],
      }),
    });
    if (!res.ok) {
      throw new Error(`Failed to create issue: HTTP ${res.status}`);
    }
    const created = (await res.json()) as { number: number };
    console.log(`[workflow-failure-alert] Created issue #${created.number}`);
    return created;
  };

  const updateIssue = async (issueNumber: number, body: string): Promise<{ number: number }> => {
    if (!token) return { number: issueNumber };
    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ body, state: "open" }),
    });
    if (!res.ok) {
      throw new Error(`Failed to update issue #${issueNumber}: HTTP ${res.status}`);
    }
    console.log(`[workflow-failure-alert] Updated issue #${issueNumber}`);
    return { number: issueNumber };
  };

  const closeIssue = async (issueNumber: number): Promise<void> => {
    if (!token) return;
    const res = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}`, {
      method: "PATCH",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ state: "closed", state_reason: "completed" }),
    });
    if (!res.ok) {
      throw new Error(`Failed to close issue #${issueNumber}: HTTP ${res.status}`);
    }
    console.log(`[workflow-failure-alert] Closed issue #${issueNumber}: the workflow succeeded.`);
  };

  const result = await processWorkflowAlert(event, {
    findExistingIssue,
    createIssue,
    updateIssue,
    closeIssue,
  });

  console.log(`[workflow-failure-alert] Result:`, JSON.stringify(result, null, 2));
}

if (process.env.NODE_ENV !== "test") {
  main().catch((err) => {
    console.error(`[workflow-failure-alert] Fatal error (fail-open):`, err);
    process.exit(0); // Fail-open: do not fail the alerter workflow itself
  });
}
