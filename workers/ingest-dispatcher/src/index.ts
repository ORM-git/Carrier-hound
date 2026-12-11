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
  DUE_WINDOW_MINUTES?: string;
  LIGHT_FIRES_ENABLED?: string;
  DISPATCH_WEBHOOK_URL?: string;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export type Workflow = "ingest.yml" | "python-ingest.yml" | "radar-refresh-cron.yml";

export interface DeclaredFire {
  workflow: Workflow;
  /** The cron expression from the workflow file that this fire belongs to. */
  cron: string;
  /** UTC minute and hour. */
  minute: number;
  hour: number;
  /** A light fire runs a rotating pair of shards; a full fire runs all twelve. */
  profile: "light" | "full" | "python" | "radar";
}

const INGEST_LIGHT_HOURS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
const PYTHON_HOURS = [2, 6, 10, 14, 18, 22];
const RADAR_HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

/** Every fire the two workflow files declare, in UTC. */
export const DECLARED_FIRES: DeclaredFire[] = [
  { workflow: "ingest.yml", cron: "0 20 * * *", minute: 0, hour: 20, profile: "full" },
  { workflow: "ingest.yml", cron: "0 22 * * *", minute: 0, hour: 22, profile: "full" },
  ...INGEST_LIGHT_HOURS.map((hour) => ({
    workflow: "ingest.yml" as Workflow,
    cron: "17 1-17 * * *",
    minute: 17,
    hour,
    profile: "light" as const,
  })),
  ...PYTHON_HOURS.map((hour) => ({
    workflow: "python-ingest.yml" as Workflow,
    cron: "47 2-23/4 * * *",
    minute: 47,
    hour,
    profile: "python" as const,
  })),
  ...RADAR_HOURS.map((hour) => ({
    workflow: "radar-refresh-cron.yml" as Workflow,
    cron: "15 */3 * * *",
    minute: 15,
    hour,
    profile: "radar" as const,
  })),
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
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
    };
  }
  // Radar declares no workflow_dispatch inputs, so a bare dispatch is the scheduled run.
  if (fire.profile === "radar") return {};
  // A full ingest fire needs no inputs: the workflow's own defaults are the scheduled behaviour.
  if (fire.profile === "full") return {};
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
      reason:
        "light fire not dispatched: ingest.yml picks its profile and its DB pre-flight from github.event.schedule, so a dispatch would run all twelve shards and skip the pre-flight",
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
  const dueWindow = Number(env.DUE_WINDOW_MINUTES ?? "10");
  if (!Number.isInteger(dueWindow) || dueWindow < 5 || dueWindow > 60) {
    throw new Error("DUE_WINDOW_MINUTES must be an integer from 5 to 60");
  }
  return {
    token,
    owner: env.REPO_OWNER?.trim() || "ORM-git",
    repo: env.REPO_NAME?.trim() || "Carrier-hound",
    branch: env.TARGET_BRANCH?.trim() || "main",
    idempotency,
    dueWindow,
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

/** Fires whose declared minute matches this tick exactly. */
export function firesAt(nowMs: number): DeclaredFire[] {
  const d = new Date(nowMs);
  return DECLARED_FIRES.filter((f) => f.minute === d.getUTCMinutes() && f.hour === d.getUTCHours());
}

export interface DueFire {
  fire: DeclaredFire;
  /** The declared slot this tick is serving, not the tick's own time. */
  fireTimeMs: number;
}

/**
 * Every declared slot inside the last `windowMinutes`, oldest first.
 *
 * Cloudflare crons are best effort: a tick can arrive late, or not at all. Matching the tick's exact
 * minute would then miss the slot for good, so the worker asks which slots are still unserved inside a
 * window instead. A slot is usually evaluated by two ticks; decideFire's idempotency window sees the
 * run the first tick started and skips the second.
 */
export function dueFires(nowMs: number, windowMinutes: number): DueFire[] {
  if (!Number.isFinite(nowMs) || !Number.isInteger(windowMinutes) || windowMinutes < 1) return [];
  const tickMinute = Math.floor(nowMs / 60_000) * 60_000;
  const out: DueFire[] = [];
  for (let back = windowMinutes - 1; back >= 0; back -= 1) {
    const slotMs = tickMinute - back * 60_000;
    for (const fire of firesAt(slotMs)) out.push({ fire, fireTimeMs: slotMs });
  }
  return out;
}

export default {
  async scheduled(event: { scheduledTime: number }, env: Env, _ctx: unknown): Promise<void> {
    const cfg = readConfig(env);
    // The tick's own scheduled minute, not Date.now(): a late tick still belongs to the slot it serves.
    const tickMs = Number.isFinite(event?.scheduledTime) ? event.scheduledTime : Date.now();
    const due = dueFires(tickMs, cfg.dueWindow);
    if (due.length === 0) return;
    for (const { fire, fireTimeMs } of due) {
      await runFire(fetch, cfg, fire, fireTimeMs);
    }
  },

  // No HTTP surface: the only write this worker makes is a workflow dispatch.
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
};
