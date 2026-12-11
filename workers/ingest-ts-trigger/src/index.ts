/**
 * Cloudflare cron trigger for the TypeScript ingest pipeline (.github/workflows/ingest.yml).
 *
 * Why: GitHub's own `schedule:` trigger is best effort and has skipped most 4-hourly fires. This worker
 * checks every 30 minutes and calls workflow_dispatch on main only when
 *   1. no ingest.yml run is queued or in progress, and
 *   2. the newest REAL run (one whose "Ingest Jobs" matrix jobs ran and succeeded, or are still running) is older than
 *      STALE_MINUTES (default 270 = 4h cadence + 30 min slack), OR the most recent attempt FAILED and is outside
 *      ATTEMPT_COOLDOWN_MINUTES. A failure must not be invisible to the thing that decides whether to run: with
 *      STALE_MINUTES alone a failed run waits for the last success to age out, which at the deployed 1440 is a day.
 * A run that the workflow's own guard skipped has a green conclusion but no ingest jobs, so it never counts as fresh.
 *
 * Safety: there is no HTTP surface (fetch returns 404). The only write is one workflow_dispatch with ref main and
 * no inputs (workflow defaults: scheduled mode, writes on, same as the cron). A failed or ambiguous dispatch is never
 * retried inside the same tick. The token is read from env.GITHUB_TOKEN and is never logged.
 */

export interface Env {
  GITHUB_TOKEN?: string;
  REPO_OWNER?: string;
  REPO_NAME?: string;
  WORKFLOW_FILE?: string;
  TARGET_BRANCH?: string;
  STALE_MINUTES?: string;
  ATTEMPT_COOLDOWN_MINUTES?: string;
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

/** A run is "real" when at least one Ingest Jobs matrix job is running/queued or finished successfully. */
export function runIsReal(jobs: JobInfo[]): boolean {
  return jobs.some(
    (j) =>
      j.name.startsWith(INGEST_JOB_PREFIX) &&
      (j.status === "queued" || j.status === "in_progress" || j.conclusion === "success")
  );
}

/** An ingest run that actually ran its Ingest Jobs matrix jobs, whatever the outcome. */
export function runIsAttempt(jobs: JobInfo[]): boolean {
  return jobs.some((j) => j.name.startsWith(INGEST_JOB_PREFIX) && (j.status === "queued" || j.status === "in_progress" || j.conclusion !== null));
}

export interface AttemptInfo { id: number; createdMs: number; failed: boolean }

/** Pure decision: runs are newest first. realRunIds is the set of runs whose jobs passed runIsReal. */
export function decide(
  runs: RunInfo[],
  realRunIds: Set<number>,
  nowMs: number,
  staleMinutes: number,
  attempts: AttemptInfo[] = [],
  cooldownMinutes: number = 60,
): Decision {
  const active = runs.find((r) => r.status === "queued" || r.status === "in_progress" || r.status === "waiting" || r.status === "pending");
  if (active) return { action: "none", reason: `run ${active.id} is ${active.status}` };

  // A failed attempt resets freshness. Without this a failed run waits for the last SUCCESS to age out, and
  // nothing covers the pipeline in the meantime - which is the case this worker exists for.
  const lastAttempt = attempts.slice().sort((a, b) => b.createdMs - a.createdMs)[0];
  if (lastAttempt && lastAttempt.failed) {
    const ageMinutes = Math.floor((nowMs - lastAttempt.createdMs) / 60000);
    if (!Number.isFinite(ageMinutes)) return { action: "none", reason: "unreadable attempt timestamp; not dispatching" };
    if (ageMinutes < cooldownMinutes) {
      return { action: "none", reason: `last attempt run ${lastAttempt.id} failed ${ageMinutes} min ago (< ${cooldownMinutes}m cooldown)` };
    }
    return {
      action: "dispatch",
      reason: `last attempt run ${lastAttempt.id} failed ${ageMinutes} min ago; the last real run does not make the pipeline fresh`,
      ageMinutes,
    };
  }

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
  // Default equals one light-fire cadence (ingest.yml runs hourly from 01 to 17 UTC), so a failing pipeline is
  // retried at most once per cadence slot rather than every tick. Not a threshold anyone has to choose: it is
  // the cadence the workflow already publishes, and it is overridable.
  const attemptCooldown = Number(env.ATTEMPT_COOLDOWN_MINUTES ?? "60");
  if (!Number.isInteger(attemptCooldown) || attemptCooldown < 15 || attemptCooldown > 1440) {
    throw new Error("ATTEMPT_COOLDOWN_MINUTES must be an integer from 15 to 1440");
  }
  return {
    token,
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    workflow: env.WORKFLOW_FILE?.trim() || "ingest.yml",
    branch: env.TARGET_BRANCH?.trim() || "main",
    stale,
    attemptCooldown,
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
  const attempts: AttemptInfo[] = [];
  if (!runs.some((r) => r.status !== "completed")) {
    // Failed runs are inspected too: a failure is the thing that must not be invisible here.
    for (const r of runs.filter((x) => x.conclusion === "success" || x.conclusion === "failure").slice(0, 4)) {
      const jr = await gh(fetchFn, c.token, `${base}/runs/${r.id}/jobs?per_page=30`);
      if (!jr.ok) throw new Error(`list jobs failed: HTTP ${jr.status}`);
      const jb: any = await jr.json();
      if (!jb || !Array.isArray(jb.jobs)) throw new Error("list jobs: unexpected response shape");
      const jobs = jb.jobs.map((j: any) => ({ name: String(j.name), status: j.status, conclusion: j.conclusion }));
      if (r.conclusion === "success" && runIsReal(jobs)) {
        real.add(r.id);
        break; // newest real success found; freshness is settled
      }
      if (r.conclusion === "failure" && runIsAttempt(jobs)) {
        attempts.push({ id: r.id, createdMs: Date.parse(r.created_at), failed: true });
      }
    }
  }
  const d = decide(runs, real, nowMs, c.stale, attempts, c.attemptCooldown);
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

export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(
      checkAndDispatch(env).catch((err) => {
        console.error("[ingest-ts-trigger] error:", err instanceof Error ? err.message : "unknown error");
      })
    );
  },
  async fetch(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  },
};
