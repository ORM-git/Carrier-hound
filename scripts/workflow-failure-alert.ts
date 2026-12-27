/**
 * Entrypoint script for .github/workflows/workflow-failure-alert.yml
 *
 * Reads event metadata from environment variables passed by GitHub Actions,
 * invokes processWorkflowAlert, dispatches Sentry alert, and creates/updates
 * the daily deduped GitHub issue.
 */

import {
  processWorkflowAlert,
  parseCronFailureTitle,
  planCronFailureSweep,
  ExistingIssueSummary,
  CompletedRun,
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

/** Exact-title lookup through the search API, which filters server-side instead of inside a page of 50. */
async function searchIssueByTitle(
  repo: string,
  headers: Record<string, string>,
  title: string
): Promise<ExistingIssueSummary | null> {
  try {
    const query = `repo:${repo} is:issue in:title "${title.replace(/"/g, '\\"')}"`;
    const res = await fetch(`https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=20`, {
      headers,
    });
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      items?: Array<{ number: number; title: string; body: string; state: string }>;
    };
    const matches = (payload.items || []).filter((item) => item.title === title);
    if (matches.length === 0) return null;
    // An open issue wins: a closed one from the same day is reopened by the update path, but only if it is the one
    // returned, and reopening a closed twin while an open one exists would split the day's count across two issues.
    const chosen = matches.find((item) => item.state === "open") || matches[0];
    return { number: chosen.number, title: chosen.title, body: chosen.body, state: chosen.state };
  } catch (err) {
    console.error(`[workflow-failure-alert] Search lookup failed (falling back to the listing):`, err);
    return null;
  }
}

/** Fallback exact-title lookup over the newest issues, for the minutes before the search index catches up. */
async function listIssueByTitle(
  repo: string,
  headers: Record<string, string>,
  title: string
): Promise<ExistingIssueSummary | null> {
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues?state=all&per_page=100`, { headers });
    if (!res.ok) return null;
    const issues = (await res.json()) as Array<{ number: number; title: string; body: string; state: string }>;
    const match = issues.find((i) => i.title === title);
    return match ? { number: match.number, title: match.title, body: match.body, state: match.state } : null;
  } catch (err) {
    console.error(`[workflow-failure-alert] Failed to query existing issues (fail-open):`, err);
    return null;
  }
}

/**
 * Open issues this workflow filed, by label. The label is set when the issue is created, so it is a server-side filter
 * and the sweep never depends on how deep a page it can reach.
 */
async function listOpenCronFailureIssues(
  repo: string,
  headers: Record<string, string>
): Promise<Array<{ number: number; title: string; body?: string }>> {
  const collected: Array<{ number: number; title: string; body?: string }> = [];
  for (let page = 1; page <= 5; page += 1) {
    const res = await fetch(
      `https://api.github.com/repos/${repo}/issues?state=open&labels=cron-failure&per_page=100&page=${page}`,
      { headers }
    );
    if (!res.ok) throw new Error(`Failed to list open cron-failure issues: HTTP ${res.status}`);
    const batch = (await res.json()) as Array<{ number: number; title: string; body?: string; pull_request?: unknown }>;
    if (!Array.isArray(batch) || batch.length === 0) break;
    for (const issue of batch) {
      if (issue.pull_request) continue;
      collected.push({ number: issue.number, title: issue.title, body: issue.body });
    }
    if (batch.length < 100) break;
  }
  return collected;
}

/** The completed runs per workflow name, newest first, or an empty list when there are none (including a dead name). */
async function completedRunsByWorkflow(
  repo: string,
  headers: Record<string, string>,
  workflowNames: Iterable<string>
): Promise<Map<string, CompletedRun[]>> {
  const byWorkflow = new Map<string, CompletedRun[]>();
  let idByName = new Map<string, number>();
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows?per_page=100`, { headers });
    if (res.ok) {
      const payload = (await res.json()) as { workflows?: Array<{ id: number; name: string }> };
      idByName = new Map((payload.workflows || []).map((wf) => [wf.name, wf.id]));
    }
  } catch (err) {
    console.error(`[workflow-failure-alert] Could not list workflows (every issue will be kept):`, err);
  }

  for (const name of workflowNames) {
    const id = idByName.get(name);
    if (!id) {
      byWorkflow.set(name, []);
      continue;
    }
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repo}/actions/workflows/${id}/runs?per_page=20`,
        { headers }
      );
      if (!res.ok) {
        byWorkflow.set(name, []);
        continue;
      }
      const payload = (await res.json()) as {
        workflow_runs?: Array<{ status: string; conclusion: string | null; created_at: string }>;
      };
      const completed = (payload.workflow_runs || [])
        .filter((run) => run.status === "completed")
        .map((run) => ({ createdAt: run.created_at, conclusion: run.conclusion }));
      byWorkflow.set(name, completed);
    } catch (err) {
      console.error(`[workflow-failure-alert] Could not read runs for '${name}' (kept open):`, err);
      byWorkflow.set(name, []);
    }
  }
  return byWorkflow;
}

async function closeIssueWithComment(
  repo: string,
  headers: Record<string, string>,
  issueNumber: number,
  comment: string
): Promise<void> {
  const commentRes = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ body: comment }),
  });
  if (!commentRes.ok) throw new Error(`Failed to comment on issue #${issueNumber}: HTTP ${commentRes.status}`);

  const closeRes = await fetch(`https://api.github.com/repos/${repo}/issues/${issueNumber}`, {
    method: "PATCH",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ state: "closed", state_reason: "completed" }),
  });
  if (!closeRes.ok) throw new Error(`Failed to close issue #${issueNumber}: HTTP ${closeRes.status}`);
}

/**
 * The scheduled sweep. It closes a day's issue only when its workflow's latest completed run succeeded, and it says in
 * the log why each kept issue was kept - "no verdict" and "recovered" must never look the same to a reader.
 */
async function runSweep(repo: string, headers: Record<string, string>): Promise<void> {
  const issues = await listOpenCronFailureIssues(repo, headers);
  const names = new Set<string>();
  for (const issue of issues) {
    const parsed = parseCronFailureTitle(issue.title);
    if (parsed) names.add(parsed.workflowName);
  }
  const latest = await completedRunsByWorkflow(repo, headers, names);
  const plan = planCronFailureSweep(issues, latest);

  console.log(
    `[workflow-failure-alert] Sweep: ${issues.length} open cron-failure issue(s) across ${names.size} workflow(s), ` +
      `${plan.close.length} to close, ${plan.keep.length} kept`
  );
  for (const kept of plan.keep) {
    console.log(`  keep #${kept.number} ${kept.title} - ${kept.reason}`);
  }
  for (const item of plan.close) {
    try {
      await closeIssueWithComment(
        repo,
        headers,
        item.number,
        `Closing: ${item.evidence}. Swept by \`workflow-failure-alert.yml\`. The workflow files a new issue if it fails again.`
      );
      console.log(`  closed #${item.number} ${item.title} - ${item.evidence}`);
    } catch (err) {
      console.error(`  could not close #${item.number} (fail-open):`, err);
    }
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

  // A scheduled run carries no workflow_run payload. It is the sweep, not an alert: it closes the day's issue when its
  // workflow has since succeeded, and leaves every issue it cannot judge open.
  if (!workflowName) {
    await runSweep(repo, headers);
    return;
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

  const findExistingIssue = async (title: string): Promise<ExistingIssueSummary | null> => {
    if (!token) return null;
    // Search filters by title on the server. The listing this used to page was the last 50 issues of any state, and
    // with 107 open cron-failure issues that window is not guaranteed to hold the day's issue - a miss creates a
    // duplicate, which then sits in the pile looking like a second failure. The listing stays as the fallback for the
    // case where the search index has not caught up with an issue this workflow created moments ago.
    const found = (await searchIssueByTitle(repo, headers, title)) || (await listIssueByTitle(repo, headers, title));
    return found;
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

  const result = await processWorkflowAlert(event, {
    findExistingIssue,
    createIssue,
    updateIssue,
  });

  console.log(`[workflow-failure-alert] Result:`, JSON.stringify(result, null, 2));
}

if (process.env.NODE_ENV !== "test") {
  main().catch((err) => {
    console.error(`[workflow-failure-alert] Fatal error (fail-open):`, err);
    process.exit(0); // Fail-open: do not fail the alerter workflow itself
  });
}
