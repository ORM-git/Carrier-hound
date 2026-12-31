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
  /** Off unless set to "true": the recovery fire is a second fire for a shard that did not finish its slice. */
  RECOVERY_ENABLED?: string;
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

/** One `ingest_runs` row, as the recovery check reads it. Only the coverage block is used. */
export interface RunRow {
  started_at?: string;
  per_source_counts?: {
    coverage?: {
      shard_id?: number;
      shard_progress?: {
        shard_id?: number;
        slice_size?: number;
        sources_left?: number;
        stopped_by?: string | null;
        complete?: boolean;
      };
    };
  };
}

export type RecoveryDecision =
  | { action: "dispatch"; shard: number; sourcesLeft: number; reason: string }
  | { action: "skip"; reason: string };

/**
 * Whether an unfinished slice should get its own fire (25 Dec 2026).
 *
 * The gap this closes: a fire that runs out of time ends `stopped_by: 'deadline'` with `complete: false` and
 * `sources_left > 0`, and it EXITS ZERO. So the step concludes success, the watchdog's attempt rule sees a
 * successful attempt, and nothing dispatches a follow-up - the shard simply waits for the rotation to come round,
 * about a cycle later. Measured on 25 Dec: every completed fire over the previous 26 ended between 101.5 and 104.9
 * minutes, i.e. on the deadline, so this is the normal ending and not an error.
 *
 * The rule, and why it is not "always recover": because the deadline stop is the normal ending, an unconditional
 * recovery would double the fire rate permanently. So a shard is recovered only when
 *   - the newest run is a deadline stop with jobs left, and recent (maxAgeMinutes),
 *   - the shard's previous deadline stop left MORE jobs behind than this one did - progress, or the same shard is
 *     simply too big for one fire and a second fire would repeat it forever,
 *   - and this is at most one recovery per tick, which is at most one per two hours.
 * A shard making no progress is never recovered again: that is the bound that makes the rule terminate.
 */
export function recoveryDecision(rows: readonly RunRow[], nowMs: number, maxAgeMinutes = 180): RecoveryDecision {
  const stops: Array<{ shard: number; at: number; sourcesLeft: number }> = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const at = Date.parse(String(row?.started_at ?? ""));
    const cov = row?.per_source_counts?.coverage;
    const sp = cov?.shard_progress;
    const shard = Number(sp?.shard_id ?? cov?.shard_id);
    const left = Number(sp?.sources_left);
    if (!Number.isFinite(at) || !Number.isInteger(shard) || shard < 0) continue;
    if (sp?.stopped_by !== "deadline" || !(left > 0)) continue;
    stops.push({ shard, at, sourcesLeft: left });
  }
  if (stops.length === 0) return { action: "skip", reason: "no run stopped on the deadline with jobs left" };
  stops.sort((a, b) => b.at - a.at);
  const newest = stops[0];
  const ageMinutes = (nowMs - newest.at) / 60_000;
  if (!(ageMinutes <= maxAgeMinutes)) {
    return { action: "skip", reason: `the newest unfinished slice is ${Math.round(ageMinutes)} min old, past the ${maxAgeMinutes}-minute window` };
  }
  const previous = stops.find((s) => s.shard === newest.shard && s.at < newest.at);
  if (previous && previous.sourcesLeft <= newest.sourcesLeft) {
    return {
      action: "skip",
      reason: `shard ${newest.shard} left ${newest.sourcesLeft} job(s) behind after leaving ${previous.sourcesLeft} last time: no progress, not recovering it again`,
    };
  }
  return {
    action: "dispatch",
    shard: newest.shard,
    sourcesLeft: newest.sourcesLeft,
    reason:
      `shard ${newest.shard} stopped on the deadline with ${newest.sourcesLeft} source(s) unvisited` +
      (previous ? ` (down from ${previous.sourcesLeft} last time)` : " (no earlier attempt in the window)"),
  };
}

/** The inputs a scheduled fire would have carried, so the dispatch is the same run, not a different one. */
export function dispatchInputs(fire: DeclaredFire): Record<string, string | boolean> {
  if (fire.workflow === "python-ingest.yml") {
    return {
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
      // The slot this dispatch replaces, as a single-fire cron (30 Dec 2026). The workflow's night profile follows the
      // fire rather than the clock, so a dispatch has to say WHICH fire it is: without this a dispatched python run is
      // a manual dispatch with the day profile, which is why the night profile was only ever reachable through the
      // schedule delivery that misses. `fire.cron` names all four slots and cannot identify one; this names one.
      fire: `${fire.minute} ${fire.hour} * * *`,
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
    recoveryEnabled: (env.RECOVERY_ENABLED ?? "").trim().toLowerCase() === "true",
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

/**
 * One row per tick, including the ticks that matched nothing (30 Dec 2026).
 *
 * Why: "the worker is ticking" was an inference from a dispatch happening to appear, and "the worker ticked at :30 and
 * found nothing due" could not be seen at all - the tick returned silently. That is how the source-health slot went
 * dark for 17 hours with no run, no error and no record. The row carries the minute, the fires that were due and what
 * the worker did with each, so the next absence is a query instead of a diagnosis.
 *
 * `cron_run_logs` is the sink because it already exists and is already read by the health checks; the Python lane's
 * claim degradation writes to it the same way. No key, no secret and no reader data goes in the row.
 */
export interface TickRecord {
  fireTimeMs: number;
  due: readonly DeclaredFire[];
  decisions: readonly { workflow: Workflow; action: string; reason?: string }[];
}

export function tickLine(tick: TickRecord): string {
  const at = new Date(tick.fireTimeMs);
  const minute = String(at.getUTCMinutes()).padStart(2, "0");
  if (tick.due.length === 0) {
    return `tick ${at.toISOString()} (:${minute}Z) -> no declared fire at this minute`;
  }
  const parts = tick.decisions.map((d) => `${d.workflow} ${d.action}${d.reason ? `: ${d.reason}` : ""}`);
  return `tick ${at.toISOString()} (:${minute}Z) -> ${parts.join("; ")}`;
}

export async function recordTick(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>, tick: TickRecord): Promise<void> {
  const line = tickLine(tick);
  console.log(line);
  if (!cfg.supabaseUrl || !cfg.supabaseKey) return;
  const at = new Date(tick.fireTimeMs);
  try {
    await fetchFn(`${cfg.supabaseUrl}/rest/v1/cron_run_logs`, {
      method: "POST",
      headers: {
        apikey: cfg.supabaseKey,
        Authorization: `Bearer ${cfg.supabaseKey}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        job_type: "ingest_dispatcher_tick",
        status: "success",
        started_at: at.toISOString(),
        completed_at: new Date().toISOString(),
        error_message: line.slice(0, 1000),
        metadata: {
          minute: at.getUTCMinutes(),
          hour: at.getUTCHours(),
          due: tick.due.map((f) => `${f.workflow}@${f.minute} ${f.hour}`),
          decisions: tick.decisions,
          dispatched: tick.decisions.filter((d) => d.action === "dispatch").length,
        },
      }),
    });
  } catch {
    /* the record is not allowed to fail the tick */
  }
}

/**
 * The last few runs' own records, newest first. Empty when the database is not configured or cannot be read: the
 * recovery check then does nothing, which is the safe direction - a fire is not added on a guess.
 */
async function recentRunRows(fetchFn: Fetch, cfg: ReturnType<typeof readConfig>): Promise<RunRow[]> {
  if (!cfg.supabaseUrl || !cfg.supabaseKey) return [];
  try {
    const url = `${cfg.supabaseUrl}/rest/v1/ingest_runs?select=started_at,per_source_counts&order=started_at.desc&limit=12`;
    const res = await fetchFn(url, {
      headers: { apikey: cfg.supabaseKey, Authorization: `Bearer ${cfg.supabaseKey}`, "User-Agent": "carrier-hound-ingest-dispatcher" },
    });
    if (!res.ok) return [];
    const body = await res.json();
    return Array.isArray(body) ? (body as RunRow[]) : [];
  } catch {
    return [];
  }
}

/**
 * Dispatch a fire for a shard that did not finish its slice. Only on a declared fire tick, so at most one per two
 * hours, and only when the decision says the shard is making progress. Disabled unless RECOVERY_ENABLED is "true".
 */
export async function recoverUnfinishedSlice(
  fetchFn: Fetch,
  cfg: ReturnType<typeof readConfig>,
  fireTimeMs: number
): Promise<RecoveryDecision> {
  if (!cfg.recoveryEnabled) return { action: "skip", reason: "recovery disabled" };
  const rows = await recentRunRows(fetchFn, cfg);
  if (rows.length === 0) return { action: "skip", reason: "no run records readable" };
  const decision = recoveryDecision(rows, fireTimeMs);
  if (decision.action === "skip") return decision;
  const fire: DeclaredFire = { workflow: "ingest.yml", cron: "17 0-23/2 * * *", minute: 17, hour: new Date(fireTimeMs).getUTCHours(), profile: "light" };
  try {
    await dispatch(fetchFn, cfg, fire, { fire: fire.cron, shard: String(decision.shard) });
    await record(fetchFn, cfg, `recovery ${new Date(fireTimeMs).toISOString()} -> dispatched shard ${decision.shard}: ${decision.reason}`, false);
  } catch (err) {
    await record(fetchFn, cfg, `recovery ${new Date(fireTimeMs).toISOString()} -> DISPATCH FAILED: ${(err as Error).message}`, true);
  }
  return decision;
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
    const decisions: Array<{ workflow: Workflow; action: string; reason?: string }> = [];
    for (const fire of due) {
      const decision = await runFire(fetch, cfg, fire, fireTimeMs);
      decisions.push({ workflow: fire.workflow, action: decision.action, reason: decision.reason });
    }
    // After the declared fire, and only on a fire tick: one recovery at most every two hours.
    if (due.some((f) => f.workflow === "ingest.yml")) {
      await recoverUnfinishedSlice(fetch, cfg, fireTimeMs);
    }
    // Every tick leaves a row, including the one that matched no declared fire: that is the tick whose silence hid
    // the missing source-health fire.
    await recordTick(fetch, cfg, { fireTimeMs, due, decisions });
  },

  // No HTTP surface: the only write this worker makes is a workflow dispatch.
  async fetch(): Promise<Response> {
    return new Response("not found", { status: 404 });
  },
};
