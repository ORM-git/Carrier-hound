/**
 * Cloudflare cron trigger that replaces GitHub's own `schedule:` delivery for the two ingest workflows.
 *
 * Why: GitHub's scheduler for this repository delivers a small fraction of the fires it declares and
 * delivers the rest hours late (see the dispatch log in the PR). This worker ticks on the exact minutes
 * the workflow files already declare, and for each declared fire it either dispatches the workflow or
 * records why it did not.
 *
 * It replaces the clock, not the judgement. Every guard inside the workflows stays where it is: the
 * dispatch is the same call a person would make by hand, with the inputs the scheduled fire would have
 * had.
 *
 * The schedule below is a copy of the `on: schedule:` blocks in
 * .github/workflows/ingest.yml and .github/workflows/python-ingest.yml. test/schedule-drift.test.ts
 * fails when the two disagree, so the copy cannot rot silently.
 */

export interface Env {
  GITHUB_TOKEN?: string;
  REPO_OWNER?: string;
  REPO_NAME?: string;
  TARGET_BRANCH?: string;
  IDEMPOTENCY_MINUTES?: string;
  LIGHT_FIRES_ENABLED?: string;
  DISPATCH_WEBHOOK_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export type Workflow = "ingest.yml" | "python-ingest.yml" | "source-health-cron.yml";

export interface DeclaredFire {
  workflow: Workflow;
  /** The cron expression from the workflow file that this fire belongs to. */
  cron: string;
  /** UTC minute and hour. */
  minute: number;
  hour: number;
  /** A light fire runs a rotating pair of shards; a full fire runs all twelve. */
  profile: "light" | "full" | "python" | "source-health";
}

// 17 0-23/2 * * *: every second hour from 00 UTC, twelve fires a day, one shard each. 12 Dec 2026: the two full
// fires are gone (a full pass is twelve waves and cannot finish inside the job timeout) and every fire is one
// wave, so there is no full profile left to schedule.
const INGEST_HOURS = [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22];
// 20 0-23/6 * * *: every sixth hour from 00 UTC (owner-approved throttle, 11 Dec 2026).
const PYTHON_HOURS = [0, 6, 12, 18];

/** Every fire the two workflow files declare, in UTC. */
export const DECLARED_FIRES: DeclaredFire[] = [
  ...INGEST_HOURS.map((hour) => ({
    workflow: "ingest.yml" as Workflow,
    cron: "17 0-23/2 * * *",
    minute: 17,
    hour,
    profile: "light" as const,
  })),
  ...PYTHON_HOURS.map((hour) => ({
    workflow: "python-ingest.yml" as Workflow,
    cron: "20 0-23/6 * * *",
    minute: 20,
    hour,
    profile: "python" as const,
  })),
  // Source Health was the one workflow left on GitHub's own schedule, and GitHub's schedule delivery is the
  // unreliable half of this repo: measured 19 Dec, the newest runs were 16 Dec 15:34Z (failure), 16 Dec 16:42Z
  // (dispatch), 17 Dec 11:12Z (failure), 17 Dec 13:38Z (dispatch), 18 Dec 10:44Z (success) and then nothing at
  // all for the 19 Dec 04:30Z slot. A watchdog that reports staleness cannot itself be the thing that silently
  // does not run. Same fire the workflow file declares, so the two cannot drift.
  { workflow: "source-health-cron.yml", cron: "30 4 * * *", minute: 30, hour: 4, profile: "source-health" },
  // Second daily slot, added with the workflow's own second cron (20 Dec 2026). The schedule copy is asserted equal
  // to the workflow files by workers/ingest-dispatcher/test/index.test.ts, so the two move together or the test fails.
  // A 12:30 dispatch and GitHub's 12:30 schedule cannot both produce a run: whichever is second finds the other
  // inside the idempotency window and skips.
  { workflow: "source-health-cron.yml", cron: "30 12 * * *", minute: 30, hour: 12, profile: "source-health" },
];

export interface RunInfo {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  event?: string;
}

export type Decision =
  | { action: "dispatch"; reason: string; inputs: Record<string, string | boolean> }
  | { action: "skip"; reason: string };

/** The inputs a scheduled fire would have carried, so the dispatch is the same run, not a different one. */
export function dispatchInputs(fire: DeclaredFire): Record<string, string | boolean> {
  if (fire.workflow === "python-ingest.yml") {
    return {
      // The fire's own cron string, so the run knows which fire it stands in for. Without it a dispatch is
      // `workflow_dispatch`, which carries no `github.event.schedule`, so python-ingest.yml's profile step could not
      // tell the 00:20Z fire (20 boards / 9,000s) from a day fire (12 / 2,400s) and every dispatcher fire ran the day
      // profile - including the night one, for as long as this worker has existed. ingest.yml has carried `fire` since
      // 13 Dec for the same reason.
      fire: fire.cron,
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
    };
  }
  // A full ingest fire needs no inputs: the workflow's own defaults are the scheduled behaviour.
  if (fire.profile === "full") return {};
  // source-health-cron.yml declares no workflow_dispatch inputs, so a dispatch carries none: sending one it does
  // not accept is a 422, not a fire.
  if (fire.profile === "source-health") return {};
  return { fire: fire.cron };
}

/**
 * Decide one fire. Runs must be newest first and belong to the same workflow.
 *
 * The idempotency window is measured backwards from the fire time, not forwards from now, so a tick
 * that Cloudflare delivers late still recognises a run GitHub created on time.
 */
export function decideFire(
  fire: DeclaredFire,
  runs: readonly RunInfo[],
  fireTimeMs: number,
  idempotencyMinutes: number,
  lightFiresEnabled: boolean
): Decision {
  if (!Number.isFinite(fireTimeMs)) return { action: "skip", reason: "unreadable fire time" };
  if (fire.profile === "light" && !lightFiresEnabled) {
    return {
      action: "skip",
      // Corrected 25 Dec 2026. The reason here used to say a light dispatch would run all twelve shards and skip the
      // DB pre-flight, because ingest.yml reads `github.event.schedule` - but that stopped being true on 13 Dec, when
      // ingest.yml gained a `fire` input and this worker started sending it on every light fire. A light dispatch does
      // behave like its scheduled fire. The only thing that stops one is this flag, so the reason should say that and
      // nothing else: a skip explained by a limitation that no longer exists is a skip nobody re-examines.
      reason:
        "light fire not dispatched: LIGHT_FIRES_ENABLED is off, so this worker deliberately carries only the python and source-health fires. The dispatch itself would behave exactly like the scheduled fire - ingest.yml accepts `fire` and every light fire sends it - the flag is the only reason.",
    };
  }
  const windowMs = idempotencyMinutes * 60_000;
  const already = runs.find((r) => {
    const t = Date.parse(r.created_at);
    if (!Number.isFinite(t)) return false;
    return t >= fireTimeMs - windowMs && t <= fireTimeMs + windowMs;
  });
  if (already) {
    return { action: "skip", reason: `run ${already.id} already exists for this fire (${already.event ?? "unknown"} at ${already.created_at})` };
  }
  const active = runs.find((r) => ["queued", "in_progress", "waiting", "pending"].includes(r.status));
  if (active) {
    return { action: "skip", reason: `run ${active.id} is ${active.status}; the fire is not stacked on top of it` };
  }
  return { action: "dispatch", reason: "no run for this fire", inputs: dispatchInputs(fire) };
}

export function readConfig(env: Env) {
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) throw new Error("Missing GITHUB_TOKEN secret");
  const idempotency = Number(env.IDEMPOTENCY_MINUTES ?? "20");
  if (!Number.isInteger(idempotency) || idempotency < 5 || idempotency > 120) {
    throw new Error("IDEMPOTENCY_MINUTES must be an integer from 5 to 120");
  }
  return {
    token,
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    branch: env.TARGET_BRANCH?.trim() || "main",
    idempotency,
    lightFiresEnabled: (env.LIGHT_FIRES_ENABLED ?? "false").trim() === "true",
    webhook: env.DISPATCH_WEBHOOK_URL?.trim() || "",
    supabaseUrl: env.SUPABASE_URL?.trim() || "",
    supabaseKey: env.SUPABASE_SERVICE_ROLE_KEY?.trim() || "",
  };
}

type Fetch = typeof fetch;

async function recentRuns(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>, workflow: Workflow): Promise<RunInfo[]> {
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${workflow}/runs?per_page=20`;
  const res = await fetchFn(url, {
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "carrier-hound-ingest-dispatcher",
    },
  });
  if (!res.ok) throw new Error(`listing runs for ${workflow} failed: HTTP ${res.status}`);
  const body = (await res.json()) as { workflow_runs?: RunInfo[] };
  return Array.isArray(body.workflow_runs) ? body.workflow_runs : [];
}

async function dispatch(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>, fire: DeclaredFire, inputs: Record<string, string | boolean>): Promise<void> {
  const url = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/actions/workflows/${fire.workflow}/dispatches`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "User-Agent": "carrier-hound-ingest-dispatcher",
    },
    body: JSON.stringify({ ref: cfg.branch, inputs }),
  });
  // 204 is the documented success. A dispatch is never retried inside the same tick: an ambiguous POST
  // could start two runs.
  if (res.status !== 204 && res.status !== 201 && res.status !== 200) {
    throw new Error(`dispatch of ${fire.workflow} failed: HTTP ${res.status}`);
  }
}

/** One line per due fire, to the log and to whatever record sink is configured. */
async function record(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>, line: string, isError: boolean): Promise<void> {
  console.log(line);
  if (cfg.webhook) {
    try {
      await fetchFn(cfg.webhook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: line, error: isError }) });
    } catch {
      /* a broken webhook must not change what the dispatcher did */
    }
  }
  if (cfg.supabaseUrl && cfg.supabaseKey) {
    try {
      await fetchFn(`${cfg.supabaseUrl}/rest/v1/error_events`, {
        method: "POST",
        headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${cfg.supabaseKey}`, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify({ route: "cron-dispatcher", error_message: line, occurred_at: new Date().toISOString(), count: 1 }),
      });
    } catch {
      /* same: the record is not allowed to fail the fire */
    }
  }
}

export async function runFire(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>, fire: DeclaredFire, fireTimeMs: number): Promise<Decision> {
  let runs: RunInfo[] = [];
  try {
    runs = await recentRuns(fetchFn, cfg, fire.workflow);
  } catch (err) {
    const line = `fire ${fire.workflow} ${fire.cron} ${new Date(fireTimeMs).toISOString()} -> skipped: could not read recent runs (${(err as Error).message})`;
    await record(fetchFn, cfg, line, true);
    return { action: "skip", reason: "could not read recent runs" };
  }
  const decision = decideFire(fire, runs, fireTimeMs, cfg.idempotency, cfg.lightFiresEnabled);
  const stamp = new Date(fireTimeMs).toISOString();
  if (decision.action === "skip") {
    await record(fetchFn, cfg, `fire ${fire.workflow} ${fire.cron} ${stamp} -> skipped: ${decision.reason}`, false);
    return decision;
  }
  try {
    await dispatch(fetchFn, cfg, fire, decision.inputs);
    await record(fetchFn, cfg, `fire ${fire.workflow} ${fire.cron} ${stamp} -> dispatched (${decision.reason})`, false);
  } catch (err) {
    await record(fetchFn, cfg, `fire ${fire.workflow} ${fire.cron} ${stamp} -> DISPATCH FAILED: ${(err as Error).message}`, true);
  }
  return decision;
}

/** Fires whose declared minute matches this tick. */
export function firesAt(nowMs: number): DeclaredFire[] {
  const d = new Date(nowMs);
  return DECLARED_FIRES.filter((f) => f.minute === d.getUTCMinutes() && f.hour === d.getUTCHours());
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Env, _ctx: unknown): Promise<void> {
    const cfg = readConfig(env);
    // The tick's own scheduled minute, not Date.now(): a late tick still belongs to the fire it was for.
    const fireTimeMs = Number.isFinite(event?.scheduledTime) ? event.scheduledTime : Date.now();
    const due = firesAt(fireTimeMs);
    if (due.length === 0) return;
    for (const fire of due) {
      await runFire(fetch, cfg, fire, fireTimeMs);
    }
  },

  // No HTTP surface: the only write this worker makes is a workflow dispatch.
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
};
