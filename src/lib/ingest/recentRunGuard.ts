/**
 * The decision the ingest guard's "Check for a recent real run" step makes, as code.
 *
 * This is a characterisation, not a redesign: it reproduces exactly what the inline `--jq` in
 * `.github/workflows/ingest.yml` does today, including the case that is arguably wrong, so the
 * workflow can call one tested thing instead of carrying its own copy of the logic.
 *
 * The two filters, verbatim from the workflow:
 *
 *   .workflow_runs[] | select(.id != ${RUN_ID}) | select(.status != "completed" or .conclusion == "success") | .id
 *   [.jobs[] | select(.name | startswith("Ingest Jobs")) | select(.status != "completed" or .conclusion == "success")] | length
 *
 * Note what the first filter means once you read it as a whole: a run counts as recent work when it
 * is **still running**, or when it **completed successfully**. A completed *failed* run does not
 * count - it did not do the work - which is why the guard does not skip a fire just because the
 * previous fire fell over.
 *
 * The second filter exists for a different reason, stated in the workflow: a run whose own guard
 * skipped the ingest jobs is green but did no work, so a successful run with no `Ingest Jobs` jobs
 * must not stop the next fire.
 *
 * KNOWN DEFECT, reproduced rather than fixed here: the window is applied to the API query as
 * `created>=${SINCE}`, so it filters on a run's **creation** time. A run that started four hours ago
 * and is still going never enters the window and is invisible to this guard. Fixing that is a
 * behaviour change and belongs in its own commit, not in the port.
 */

export interface GuardWorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  /** ISO 8601, as the Actions API returns it. */
  created_at: string;
}

export interface GuardJob {
  name: string;
  status: string;
  conclusion: string | null;
}

export interface RecentRunDecision {
  skip: boolean;
  /** The run that caused the skip, when there is one. */
  runId?: number;
  /** How many of its ingest jobs were running or succeeded. */
  jobCount?: number;
  /** Every run that passed the candidate filter, in the order the API returned them. */
  candidates: number[];
}

/** `status != "completed" or conclusion == "success"`, the condition both filters share. */
function isLiveOrSuccessful(status: string, conclusion: string | null): boolean {
  return status !== "completed" || conclusion === "success";
}

/** A run the guard will look at: any run but this one that is still running or completed green. */
export function isCandidateRun(run: GuardWorkflowRun, currentRunId: number): boolean {
  return run.id !== currentRunId && isLiveOrSuccessful(run.status, run.conclusion);
}

/** A job that counts as ingest work: an `Ingest Jobs …` job that is running or completed green. */
export function countsAsIngestWork(job: GuardJob): boolean {
  return job.name.startsWith("Ingest Jobs") && isLiveOrSuccessful(job.status, job.conclusion);
}

/**
 * The `SINCE` the workflow computes: `date -u -d "<minutes> minutes ago" +%Y-%m-%dT%H:%M:%SZ`.
 *
 * Second precision, no milliseconds, trailing `Z` - the format the API's `created>=` compares against,
 * and the reason this returns a string rather than a Date.
 */
export function recentRunSince(minutes: number, now: Date): string {
  const since = new Date(now.getTime() - minutes * 60_000);
  return since.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * The API-side window: `created>=SINCE`. Applied before the candidate filter, exactly as the API does.
 *
 * This is where the known defect lives - it compares creation time, not completion or activity - so it
 * is a named step rather than an inline comparison, and the test that pins the defect names it.
 */
export function runsWithinWindow(runs: readonly GuardWorkflowRun[], since: string): GuardWorkflowRun[] {
  return runs.filter((run) => run.created_at >= since);
}

/**
 * Decide whether this fire should be skipped because a recent run is already doing the work.
 *
 * `jobsForRun` is called only for runs that pass the candidate filter, in the order the API returned
 * them, and stops at the first run with ingest work - the same early `break` the shell loop makes.
 */
export function decideRecentRunSkip(
  runs: readonly GuardWorkflowRun[],
  currentRunId: number,
  jobsForRun: (runId: number) => readonly GuardJob[]
): RecentRunDecision {
  const candidates: number[] = [];
  for (const run of runs) {
    if (!isCandidateRun(run, currentRunId)) continue;
    candidates.push(run.id);
    const jobCount = jobsForRun(run.id).filter(countsAsIngestWork).length;
    if (jobCount > 0) return { skip: true, runId: run.id, jobCount, candidates };
  }
  return { skip: false, candidates };
}
