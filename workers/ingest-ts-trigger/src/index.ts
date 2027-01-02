/**
 * Cloudflare cron fallback for the workflows this repo cannot rely on GitHub to schedule.
 *
 * GitHub's `schedule:` trigger is unreliable, not dead. It skipped fires badly around 10-11 Dec 2026 (a 7-hour gap
 * on 10 Dec, a 6h45 gap on 11 Dec, on a two-hourly schedule) and this file used to say it had stopped delivering for
 * every workflow at 11 Dec 11:28:33Z. That is false for ingest.yml: five of the twenty ingest runs in the 24 hours to
 * 25 Dec 20:40Z arrived as `schedule` events (run 356 at 2026-12-24T19:58:53Z, 359 at 00:15:18Z, 366 at
 * 06:16:17Z, 370 at 13:59:16Z, 373 at 19:50:11Z), so what follows covers gaps in a live trigger rather than replacing
 * a dead one - and a comment claiming otherwise hides a third source of fires for this workflow. The fallback
 * dispatcher, which used to cover only ingest.yml, now covers every workflow
 * whose absence actually costs something - see FALLBACK_WORKFLOWS - and ON_GITHUB_SCHEDULER names the ones
 * deliberately left alone, with the reason. A test asserts that every scheduled workflow in the repo appears in
 * one of those two lists, so a new cron cannot arrive uncovered and silent.
 *
 * The original ingest-only note, still true:
 *
 * Why: GitHub's own `schedule:` trigger is best effort and has skipped most 4-hourly fires. This worker
 * checks every 30 minutes and calls workflow_dispatch on main only when
 *   1. the runs list was read, it holds at least one run, and no ingest.yml run in it is queued, in progress, waiting
 *      or pending, and
 *   2. the newest REAL run (one whose "Ingest Jobs" matrix jobs ran and succeeded, or are still running) is older than
 *      STALE_MINUTES (default 270 = 4h cadence + 30 min slack).
 * A run that the workflow's own guard skipped has a green conclusion but no ingest jobs, so it never counts as fresh.
 * An empty or failed runs list is unknown, not idle: ingest.yml is not dispatched, the log says why, and the next tick
 * decides again. A dispatch on an empty read lands on top of a live run, and GitHub then cancels the pending one. For
 * every other workflow an empty list still dispatches, because that is how a new workflow gets its first run.
 *
 * Safety: there is no HTTP surface (fetch returns 404). The only write is one workflow_dispatch with ref main and
 * no inputs, which means the workflow's OWN input defaults decide what runs - they are not the cron's defaults, and this
 * comment used to claim they were. company-logo-repair.yml defaults to mode=dry-run, so every dispatched sweep ran as a
 * dry-run until its verify default was raised on 30 Dec 2026; a workflow whose defaults differ from its cron needs
 * checking whenever it is registered here. A failed or ambiguous dispatch is never retried inside the same tick. The
 * token is read from env.GITHUB_TOKEN and is never logged.
 */

export interface Env {
  GITHUB_TOKEN?: string;
  REPO_OWNER?: string;
  REPO_NAME?: string;
  WORKFLOW_FILE?: string;
  TARGET_BRANCH?: string;
  STALE_MINUTES?: string;
  /** Set by the deploy workflow's --var, so /version can answer what is running. */
  WORKER_COMMIT?: string;
  WORKER_BUILT_AT?: string;
}

export interface RunInfo {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  event?: string;
}
export interface JobInfo { name: string; status: string; conclusion: string | null }

export type Decision =
  | { action: "none"; reason: string }
  | { action: "dispatch"; reason: string; ageMinutes: number | null };

const INGEST_JOB_PREFIX = "Ingest Jobs";
/** The runs read has no time window: it returns the newest runs however old they are, so a quiet spell never empties it. */
const EMPTY_RUNS_READ = "the runs list came back empty, so the run state is unknown; not dispatching";

/** A run is "real" when at least one Ingest Jobs matrix job is running/queued or finished successfully. */
export function runIsReal(jobs: JobInfo[]): boolean {
  return jobs.some(
    (j) =>
      j.name.startsWith(INGEST_JOB_PREFIX) &&
      (j.status === "queued" || j.status === "in_progress" || j.conclusion === "success")
  );
}

/** Pure decision: runs are newest first. realRunIds is the set of runs whose jobs passed runIsReal. */
export function decide(runs: RunInfo[], realRunIds: Set<number>, nowMs: number, staleMinutes: number): Decision {
  const active = runs.find((r) => r.status === "queued" || r.status === "in_progress" || r.status === "waiting" || r.status === "pending");
  if (active) return { action: "none", reason: `run ${active.id} is ${active.status}` };
  if (runs.length === 0) return { action: "none", reason: EMPTY_RUNS_READ };
  const lastReal = runs.find((r) => realRunIds.has(r.id));
  if (!lastReal) return { action: "dispatch", reason: "no real ingest run in the recent window", ageMinutes: null };
  const age = Math.floor((nowMs - Date.parse(lastReal.created_at)) / 60000);
  if (!Number.isFinite(age)) return { action: "none", reason: "unreadable run timestamp; not dispatching" };
  if (age < staleMinutes) return { action: "none", reason: `last real run ${lastReal.id} is ${age} min old (< ${staleMinutes})` };
  return { action: "dispatch", reason: `last real run ${lastReal.id} is ${age} min old (>= ${staleMinutes})`, ageMinutes: age };
}

export function readConfig(env: Env) {
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) throw new Error("Missing GITHUB_TOKEN secret");
  const stale = Number(env.STALE_MINUTES ?? "270");
  if (!Number.isInteger(stale) || stale < 60 || stale > 1440) throw new Error("STALE_MINUTES must be an integer from 60 to 1440");
  return {
    token,
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    workflow: env.WORKFLOW_FILE?.trim() || "ingest.yml",
    branch: env.TARGET_BRANCH?.trim() || "main",
    stale,
  };
}

type Fetch = typeof fetch;

async function gh(fetchFn: Fetch, token: string, url: string, init: RequestInit = {}): Promise<Response> {
  return fetchFn(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "carrier-hound-ingest-ts-trigger",
      ...(init.headers || {}),
    },
  });
}

export async function checkAndDispatch(env: Env, fetchFn: Fetch = fetch, nowMs: number = Date.now()): Promise<Decision & { dispatched?: boolean }> {
  const c = readConfig(env);
  const base = `https://api.github.com/repos/${c.owner}/${c.repo}/actions`;
  const runsRes = await gh(fetchFn, c.token, `${base}/workflows/${c.workflow}/runs?per_page=15&branch=${encodeURIComponent(c.branch)}`);
  if (!runsRes.ok) throw new Error(`list runs failed: HTTP ${runsRes.status}`);
  const body: any = await runsRes.json();
  if (!body || !Array.isArray(body.workflow_runs)) throw new Error("list runs: unexpected response shape");
  const runs: RunInfo[] = body.workflow_runs.map((r: any) => ({ id: r.id, status: r.status, conclusion: r.conclusion, created_at: r.created_at, event: r.event }));
  runs.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

  // Cheap pre-check, then look at jobs only for completed successful runs, newest first, until one is real (max 4 calls).
  const real = new Set<number>();
  if (!runs.some((r) => r.status !== "completed")) {
    for (const r of runs.filter((x) => x.conclusion === "success").slice(0, 4)) {
      const jr = await gh(fetchFn, c.token, `${base}/runs/${r.id}/jobs?per_page=30`);
      if (!jr.ok) throw new Error(`list jobs failed: HTTP ${jr.status}`);
      const jb: any = await jr.json();
      if (!jb || !Array.isArray(jb.jobs)) throw new Error("list jobs: unexpected response shape");
      if (runIsReal(jb.jobs.map((j: any) => ({ name: String(j.name), status: j.status, conclusion: j.conclusion })))) {
        real.add(r.id);
        break;
      }
    }
  }
  const d = decide(runs, real, nowMs, c.stale);
  if (d.action !== "dispatch") {
    console.log(`[ingest-ts-trigger] no dispatch: ${d.reason}`);
    return d;
  }
  const res = await gh(fetchFn, c.token, `${base}/workflows/${c.workflow}/dispatches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: c.branch }),
  });
  if (res.status !== 204) {
    // Not retried in this tick; the next tick re-checks run state first.
    throw new Error(`dispatch failed: HTTP ${res.status}`);
  }
  console.log(`[ingest-ts-trigger] dispatched ${c.workflow} on ${c.branch}: ${d.reason}`);
  return { ...d, dispatched: true };
}

export type Safety = "read" | "writes" | "deletes" | "money";
export type RealRunRule = "ingest-jobs" | "any-completed";

export interface WorkflowRule {
  key: string;
  workflow: string;
  /** How often this workflow is meant to fire. */
  cadenceMinutes: number;
  /** How late it may be before the fallback steps in. Wider for anything that deletes or sends mail. */
  slackMinutes: number;
  safety: Safety;
  /** ingest.yml needs a run whose Ingest Jobs matrix job actually ran; the others just need a completed run. */
  realRun: RealRunRule;
}

/**
 * Every workflow the fallback covers. Slack is not decoration: it is the double-fire guard. A workflow that
 * fires on time is never dispatched, because a run newer than cadence + slack counts as the schedule having
 * worked. Deletes get the widest slack of the set and money sits above writes, because being a few hours late
 * is cheaper than running twice.
 */
export const FALLBACK_WORKFLOWS: WorkflowRule[] = [
  { key: "ingest", workflow: "ingest.yml", cadenceMinutes: 120, slackMinutes: 30, safety: "writes", realRun: "ingest-jobs" },
  { key: "company-logo-repair", workflow: "company-logo-repair.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" },
  // The file declares a 7,37 cron and this entry must deliver it. This used to say GitHub's own scheduler "has not
  // fired this workflow since 11 Dec 11:28:33Z", which is false: two of this workflow's runs on 1 Jan 2027 were
  // schedule deliveries, 28.9 and 20.3 minutes after the :07 fire its `7,37` cron declares. Late, not
  // absent, is why the worker holds the cadence. It used to say 180 here while the file said
  // `*/10`, and neither number was checked against the other, which is how a ten-minute claim turned into a
  // four-hourly refresh nobody could explain. An ingest completing also dispatches this workflow directly
  // (workflow_run in radar-refresh-cron.yml); a run newer than cadence + slack stands this entry down, so the
  // two triggers cannot double-fire.
  { key: "radar-refresh", workflow: "radar-refresh-cron.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" },
  { key: "inbound-poll", workflow: "inbound-poll-cron.yml", cadenceMinutes: 240, slackMinutes: 60, safety: "writes", realRun: "any-completed" },
  // 6-hourly cron plus an hour of slack. This used to be two hours of slack, which put the backstop at eight
  // hours against a six-hour cadence: a fallback that far behind is a second schedule, not a backstop.
  { key: "python-ingest", workflow: "python-ingest.yml", cadenceMinutes: 360, slackMinutes: 60, safety: "writes", realRun: "any-completed" },
  { key: "daily-digest", workflow: "daily-digest-cron.yml", cadenceMinutes: 1440, slackMinutes: 120, safety: "writes", realRun: "any-completed" },
  // Three-hourly since 23 Dec 2026 (was six-hourly since 25ac66d0b, 21 Dec), and it writes: a missed slot leaves that
  // source's posted_at backfill behind, which is exactly the kind of quiet drift the fallback exists for. Its own run
  // now fails when it had dates to fill and filled none. This said 1440 until 22 Dec, so the backstop waited 26 hours
  // behind a six-hour schedule and called that normal. The cadence here is read against the workflow's own cron by
  // cadence-from-cron.test.ts, so it has to move with the cron or that cell goes red - which is what caught it.
  { key: "description-backfill", workflow: "description-backfill.yml", cadenceMinutes: 180, slackMinutes: 120, safety: "writes", realRun: "any-completed" },
  // Twelve-hourly since 20 Dec 2026, when a second daily slot (04:30 and 12:30) was added because GitHub drops
  // scheduled events. The gap between the two slots is 8h one way and 16h the other, and this fallback fires when
  // the newest run is older than cadence + slack, so the slack has to clear that 16h gap: at 120 minutes it would
  // have dispatched every night at 02:30, two hours before the 04:30 cron, forever. 720 + 360 = 18h notices a dead
  // schedule two hours after the 04:30 slot would have run, and never fires on a healthy one.
  { key: "source-health", workflow: "source-health-cron.yml", cadenceMinutes: 720, slackMinutes: 360, safety: "read", realRun: "any-completed" },
  { key: "dunning-dispatch", workflow: "dunning-dispatch-cron.yml", cadenceMinutes: 1440, slackMinutes: 180, safety: "money", realRun: "any-completed" },
  { key: "retention-purge", workflow: "retention-cron.yml", cadenceMinutes: 10080, slackMinutes: 720, safety: "deletes", realRun: "any-completed" },
  { key: "corpus-cleanup", workflow: "ingest-cleanup-cron.yml", cadenceMinutes: 1440, slackMinutes: 360, safety: "deletes", realRun: "any-completed" },
  // Every 30 minutes and it writes: a run that stops is invisible, because an idle worker and a broken one look the
  // same from the outside. Slack equals the cadence, so a run from within the last hour stands the dispatch down and
  // the two triggers cannot double-fire.
  { key: "enrich-worker", workflow: "enrich-worker.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" },
  // The job-function facet snapshot. Its `workflow_run` trigger is the delivery path; this entry is what makes its
  // `*/30` cron real. This entry used to say GitHub's scheduler "has not delivered this repo's crons since 11 Dec
  // 2026", which is false, and the correction matters because the reason is different: on 1 Jan 2027 ingest.yml #458
  // was created at 23:37:23Z for the 22:17 fire and python-ingest #290 at 19:53:07Z for 18:20, both event=schedule -
  // 80 and 93 minutes late (ingest.yml declares :17 past even hours only, so 23:17 is not a fire). Late, not absent, is
  // the case: a delivery 80 to 93 minutes late cannot be the clock. Measured on
  // build 9b4f5c9af45c: the snapshot the sheet was reading was 108-109 minutes old with no clock to refresh it, so the
  // backstop is the fix for a reader-visible staleness rather than a tidiness item. Slack equals the cadence, so a run
  // from within the last hour stands this down and the two triggers cannot double-fire.
  { key: "job-function-facets", workflow: "job-function-facets-refresh.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" },
  // The drift check was on GitHub's scheduler until 30 Dec 2026, on the stated ground that "a missed fire costs one
  // interval and the next one covers it". Measured across its 27 runs since it was created on 23 Dec: median gap 6.5
  // hours, worst 10.6, against a `*/15` cron. It had never once run at the cadence it declared, so a missed fire cost
  // up to ten hours of drift coverage rather than fifteen minutes - and the check that exists to notice production
  // falling behind was itself the thing nobody was watching. Read-only, so the widest slack in the set: a run from
  // within the last 45 minutes stands the dispatch down and the cron and the worker cannot double-fire.
  { key: "deploy-drift", workflow: "deploy-drift.yml", cadenceMinutes: 15, slackMinutes: 30, safety: "read", realRun: "any-completed" },
];

/**
 * Scheduled workflows deliberately left on GitHub's scheduler, and why. These are weekly and none of them is
 * user-facing in real time; three also run on pull requests, so a missed weekly run costs almost nothing.
 */
export const ON_GITHUB_SCHEDULER: Record<string, string> = {
  "capacity-report-cron.yml": "weekly capacity report; a missed week is not user-facing",
  // Daily, read only, and its absence costs a day of the record rather than a user-facing gap. The GitHub
  // scheduler is best effort; a missed fire is visible in the run history, and nothing downstream depends on it.
  "dead-link-dry-run.yml": "daily read-only dead-link count; a missed day costs a day of the record, not a user-facing gap",
  "db-health-probe.yml": "weekly read-only probe; the ingest watchdog covers live DB health",
  "db-reconciliation.yml": "daily audit; late is fine, and a double run costs a full reconcile",
  "license-guard.yml": "weekly check that also runs on pull requests",
  "plan-regression.yml": "weekly check that also runs on pull requests",
  "security-scan.yml": "weekly scan that also runs on pull requests",
  // Deliberately NOT in FALLBACK_WORKFLOWS: the probe exists to find out whether the GitHub scheduler fires this slot
  // at all, so a worker rescue dispatch would destroy the signal it is measuring.
  "scheduler-probe.yml": "throwaway probe that measures whether a cron slot fires; a fallback dispatch would erase the result",
};

const NON_FRESH_CONCLUSIONS = new Set(["failure", "cancelled", "timed_out", "action_required", "startup_failure"]);

export type WorkflowDecision = Decision & { key: string; workflow: string };

/**
 * Pure per-workflow decision. `runs` are newest first; `freshRunIds` are the runs that count as this workflow
 * having done its work (see runIsReal for ingest, any completed run for the rest).
 */
export function decideWorkflow(
  rule: WorkflowRule,
  runs: RunInfo[],
  freshRunIds: Set<number>,
  nowMs: number
): WorkflowDecision {
  const base = { key: rule.key, workflow: rule.workflow };
  const active = runs.find(
    (r) => r.status === "queued" || r.status === "in_progress" || r.status === "waiting" || r.status === "pending"
  );
  if (active) return { ...base, action: "none", reason: `run ${active.id} is ${active.status}` };
  const threshold = rule.cadenceMinutes + rule.slackMinutes;
  if (runs.length === 0) {
    if (rule.realRun === "ingest-jobs") return { ...base, action: "none", reason: EMPTY_RUNS_READ };
    return { ...base, action: "dispatch", reason: "no run in the recent window", ageMinutes: null };
  }
  const lastFresh = runs.find((r) => freshRunIds.has(r.id));

  // For a workflow with no internal guard, any completed run is the schedule delivering: a run inside the window
  // blocks the fallback whatever it concluded, so a workflow that keeps failing is retried once per cadence -
  // the same rate its own cron would give it - instead of on every 30-minute tick.
  if (rule.realRun === "any-completed") {
    const newest = runs[0];
    const age = Math.floor((nowMs - Date.parse(newest.created_at)) / 60000);
    if (!Number.isFinite(age)) return { ...base, action: "none", reason: "unreadable run timestamp; not dispatching" };
    if (age < threshold) {
      return { ...base, action: "none", reason: `newest run ${newest.id} is ${age} min old (< ${threshold})` };
    }
    return {
      ...base,
      action: "dispatch",
      reason: `newest run ${newest.id} is ${age} min old (>= ${threshold}, cadence ${rule.cadenceMinutes} + slack ${rule.slackMinutes})`,
      ageMinutes: age,
    };
  }

  // ingest.yml has its own guard, so a green run whose ingest jobs were skipped proves nothing: the age that
  // matters is the newest run that actually did the work.
  if (!lastFresh) {
    return { ...base, action: "dispatch", reason: "no real ingest run in the recent window", ageMinutes: null };
  }
  const age = Math.floor((nowMs - Date.parse(lastFresh.created_at)) / 60000);
  if (!Number.isFinite(age)) return { ...base, action: "none", reason: "unreadable run timestamp; not dispatching" };
  if (age < threshold) {
    return { ...base, action: "none", reason: `last real run ${lastFresh.id} is ${age} min old (< ${threshold})` };
  }
  return {
    ...base,
    action: "dispatch",
    reason: `last real run ${lastFresh.id} is ${age} min old (>= ${threshold}, cadence ${rule.cadenceMinutes} + slack ${rule.slackMinutes})`,
    ageMinutes: age,
  };
}

/** Whether a completed run counts as this workflow having done its work. */
export function runCounts(rule: WorkflowRule, run: RunInfo, jobs: JobInfo[] | null): boolean {
  if (run.status !== "completed") return false;
  if (rule.realRun === "ingest-jobs") return jobs ? runIsReal(jobs) : false;
  return !NON_FRESH_CONCLUSIONS.has(String(run.conclusion));
}

export interface WorkflowOutcome {
  key: string;
  workflow: string;
  state: string;
  decision: WorkflowDecision;
  dispatched: boolean;
  error?: string;
}

async function workflowState(fetchFn: Fetch, token: string, base: string, workflow: string): Promise<string> {
  const res = await gh(fetchFn, token, `${base}/workflows/${workflow}`);
  if (!res.ok) throw new Error(`workflow state failed: HTTP ${res.status}`);
  const body: any = await res.json();
  return String(body?.state ?? "unknown");
}

/**
 * Check one workflow and dispatch it only if it is enabled, idle and late. A disabled workflow is skipped and
 * reported as such: dispatching it returns 422 and would look like a failure of the fallback rather than a
 * deliberate disable.
 */
export async function checkWorkflow(
  rule: WorkflowRule,
  env: Env,
  fetchFn: Fetch = fetch,
  nowMs: number = Date.now(),
  opts: { skipStateCheck?: boolean } = {}
): Promise<WorkflowOutcome> {
  const c = readConfig({ ...env, WORKFLOW_FILE: rule.workflow });
  const base = `https://api.github.com/repos/${c.owner}/${c.repo}/actions`;
  const state = opts.skipStateCheck ? "unchecked" : await workflowState(fetchFn, c.token, base, c.workflow);
  if (state === "disabled_manually" || state === "disabled_inactivity") {
    const decision: WorkflowDecision = {
      key: rule.key,
      workflow: rule.workflow,
      action: "none",
      reason: `workflow is ${state}`,
    };
    console.log(`[cron-fallback] ${rule.key}: no dispatch (${state})`);
    return { key: rule.key, workflow: rule.workflow, state, decision, dispatched: false };
  }

  const runsRes = await gh(fetchFn, c.token, `${base}/workflows/${c.workflow}/runs?per_page=15&branch=${encodeURIComponent(c.branch)}`);
  if (!runsRes.ok) throw new Error(`list runs failed: HTTP ${runsRes.status}`);
  const body: any = await runsRes.json();
  if (!body || !Array.isArray(body.workflow_runs)) throw new Error("list runs: unexpected response shape");
  const runs: RunInfo[] = body.workflow_runs
    .map((r: any) => ({ id: r.id, status: r.status, conclusion: r.conclusion, created_at: r.created_at, event: r.event }))
    .sort((a: RunInfo, b: RunInfo) => Date.parse(b.created_at) - Date.parse(a.created_at));

  const fresh = new Set<number>();
  const completedRecent = runs.filter((r) => r.status === "completed").slice(0, 4);
  for (const r of completedRecent) {
    let jobs: JobInfo[] | null = null;
    if (rule.realRun === "ingest-jobs") {
      const jr = await gh(fetchFn, c.token, `${base}/runs/${r.id}/jobs?per_page=30`);
      if (!jr.ok) throw new Error(`list jobs failed: HTTP ${jr.status}`);
      const jb: any = await jr.json();
      if (!jb || !Array.isArray(jb.jobs)) throw new Error("list jobs: unexpected response shape");
      jobs = jb.jobs.map((j: any) => ({ name: String(j.name), status: j.status, conclusion: j.conclusion }));
    }
    if (runCounts(rule, r, jobs)) fresh.add(r.id);
  }

  const decision = decideWorkflow(rule, runs, fresh, nowMs);
  if (decision.action !== "dispatch") {
    console.log(`[cron-fallback] ${rule.key}: no dispatch: ${decision.reason}`);
    return { key: rule.key, workflow: rule.workflow, state, decision, dispatched: false };
  }
  const res = await gh(fetchFn, c.token, `${base}/workflows/${c.workflow}/dispatches`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ref: c.branch }),
  });
  if (res.status !== 204) {
    // Not retried inside this tick; the next tick re-reads run state first.
    throw new Error(`dispatch failed: HTTP ${res.status}`);
  }
  console.log(`[cron-fallback] ${rule.key}: dispatched ${rule.workflow} on ${c.branch}: ${decision.reason}`);
  return { key: rule.key, workflow: rule.workflow, state, decision, dispatched: true };
}

/** Every covered workflow, one at a time. One workflow's failure never stops the others. */
export async function checkAll(
  env: Env,
  fetchFn: Fetch = fetch,
  nowMs: number = Date.now(),
  rules: WorkflowRule[] = FALLBACK_WORKFLOWS
): Promise<WorkflowOutcome[]> {
  const outcomes: WorkflowOutcome[] = [];
  for (const rule of rules) {
    try {
      outcomes.push(await checkWorkflow(rule, env, fetchFn, nowMs));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[cron-fallback] ${rule.key}: ${message}`);
      outcomes.push({
        key: rule.key,
        workflow: rule.workflow,
        state: "unknown",
        decision: { key: rule.key, workflow: rule.workflow, action: "none", reason: `error: ${message}` },
        dispatched: false,
        error: message,
      });
    }
  }
  return outcomes;
}

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(
      checkAll(env).catch((err) => {
        console.error("[cron-fallback] error:", err instanceof Error ? err.message : "unknown error");
      })
    );
  },
  /**
   * `GET /version` answers "what is running here", which nothing could answer before: the
   * registry in this file decides how often each workflow fires, so a stale deploy silently
   * changes the schedule while the repo says otherwise. The values come from the deploy
   * workflow's --var; "unknown" means it was deployed by hand without them.
   */
  async fetch(request: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/version") {
      return new Response(
        JSON.stringify({
          worker: "carrier-hound-ingest-ts-trigger",
          commit: env.WORKER_COMMIT || "unknown",
          builtAt: env.WORKER_BUILT_AT || "unknown",
        }),
        { headers: { "content-type": "application/json", "cache-control": "no-store" } }
      );
    }
    return new Response("Not found", { status: 404 });
  },
};
