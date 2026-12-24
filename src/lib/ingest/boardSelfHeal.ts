/**
 * Per-board self-healing for the scheduled job ingestion (owner decision 4 Dec 2026, 21:38 IST).
 *
 * Pure and dependency-free. Behind BOARD_SELF_HEAL_ENABLED (default OFF); with the flag off scripts/ingest.ts does not
 * call any of this and behaves exactly as before.
 *
 * Rules:
 *  - Isolation: one board's failure never stops another board. A board is judged only from its own history.
 *  - Retry with backoff on TRANSIENT errors only (timeouts, connection resets, 5xx). Permanent errors (404/410/401/403,
 *    "no adapter") and 429 are NOT retried in-run: hammering a rate-limited or gone host is the wrong answer.
 *  - Quarantine after `quarantineAfter` consecutive failed runs (a run fails only after its retries are spent).
 *    A quarantined board is skipped but stays visible as red/quarantined; it is never hidden or deleted.
 *  - Periodic re-probe: a quarantined board is fetched again once `probeEveryHours` has passed since its last probe.
 *    One success returns it to healthy at once; a failed probe keeps it quarantined and restarts the probe clock.
 *  - State lives in ingest_runs.per_source_counts.coverage.board_health (existing jsonb, no schema change). It is re-emitted
 *    by every run of the board's shard, so it persists while the board is skipped. Missing or unreadable state fails OPEN:
 *    the board simply runs.
 *
 * VISIBILITY TRAP (24 Dec 2026) - read this before turning the flag on.
 *  A quarantined skip returns before the fetch and before the stats are recorded, so the board writes NO fetch-evidence
 *  row. That is deliberate (a skip is not a read), but it means any coverage report built from fetch evidence sees a
 *  quarantined board exactly as it sees a board that has never been read: an absence. During the 24 Dec coverage
 *  subtraction that would have been a false negative - 24 never-read boards were being explained, and a quarantined
 *  board would have looked identical.
 *  When this flag is enabled, the skip path must write an evidence row that says "skipped, quarantined" (outcome
 *  deliberately not a read: it must not count toward coverage, but it must be visible as a skip rather than as an
 *  absence). Until then, any query that reads coverage from fetch evidence must exclude boards with a quarantined
 *  board_health record, or say plainly that it cannot distinguish the two.
 */

export type BoardState = "healthy" | "failing" | "quarantined";

export interface BoardRecord {
  /** Consecutive failed runs (after retries). 0 = healthy. */
  consecutiveFailures: number;
  lastOkAt?: string;
  lastFailAt?: string;
  lastError?: string;
  quarantinedAt?: string;
  /** Last time a quarantined board was actually fetched. */
  lastProbeAt?: string;
  /** ISO time this record was written; used to pick the newest record per board. */
  updatedAt?: string;
}

export interface SelfHealConfig {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  quarantineAfter: number;
  probeEveryHours: number;
}

export const DEFAULT_SELF_HEAL_CONFIG: SelfHealConfig = {
  maxAttempts: 3,
  baseDelayMs: 1000,
  maxDelayMs: 15_000,
  quarantineAfter: 5,
  probeEveryHours: 12,
};

export const BOARD_SELF_HEAL_FLAG = "BOARD_SELF_HEAL_ENABLED";

export function selfHealEnabled(value: string | undefined | null): boolean {
  return value === "true";
}

function positiveInt(v: string | undefined, fallback: number, min = 1, max = 1_000_000): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
}

export function loadSelfHealConfig(env: Record<string, string | undefined> = {}): SelfHealConfig {
  const d = DEFAULT_SELF_HEAL_CONFIG;
  return {
    maxAttempts: positiveInt(env.BOARD_RETRY_ATTEMPTS, d.maxAttempts, 1, 5),
    baseDelayMs: positiveInt(env.BOARD_RETRY_BASE_MS, d.baseDelayMs, 0, 60_000),
    maxDelayMs: positiveInt(env.BOARD_RETRY_MAX_MS, d.maxDelayMs, 0, 120_000),
    quarantineAfter: positiveInt(env.BOARD_QUARANTINE_AFTER, d.quarantineAfter, 1, 100),
    probeEveryHours: positiveInt(env.BOARD_PROBE_EVERY_HOURS, d.probeEveryHours, 1, 24 * 14),
  };
}

export type ErrorClass = "transient" | "permanent" | "rate_limited";

/** HTTP status from common error shapes (status, statusCode, response.status, or "HTTP 503" / "status 503" in the message). */
export function errorStatus(err: unknown): number | null {
  const e = err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown }; message?: unknown } | null;
  for (const v of [e?.status, e?.statusCode, e?.response?.status]) {
    if (typeof v === "number" && v >= 100 && v < 600) return v;
  }
  const m = /\b(?:http|status|code)\s*[:=]?\s*(\d{3})\b/i.exec(String(e?.message ?? ""));
  return m ? Number(m[1]) : null;
}

export function classifyError(err: unknown): ErrorClass {
  const status = errorStatus(err);
  if (status === 429) return "rate_limited";
  if (status !== null) {
    if (status >= 500 || status === 408) return "transient";
    return "permanent"; // 4xx: gone, forbidden, bad slug, unauthorized
  }
  const msg = String((err as { message?: unknown } | null)?.message ?? err ?? "").toLowerCase();
  if (/no adapter implemented|forbidden domain|robots/.test(msg)) return "permanent";
  if (/timeout|timed out|etimedout|econnreset|econnrefused|enotfound|eai_again|socket hang up|network|fetch failed|aborted|und_err/.test(msg)) {
    return "transient";
  }
  return "permanent"; // unknown errors are not retried: a retry must be justified by a known transient cause
}

export interface RetryDeps {
  sleep?: (ms: number) => Promise<void>;
  /** 0..1, used for +-20% jitter so boards do not retry in lockstep. */
  random?: () => number;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

/** Jitter source without the banned random API: sub-second clock fraction, enough to de-sync retries. Not security relevant. */
export function clockJitter(): number {
  return (Date.now() % 1000) / 1000;
}

export function backoffDelayMs(attempt: number, cfg: Pick<SelfHealConfig, "baseDelayMs" | "maxDelayMs">, random: () => number = clockJitter): number {
  const raw = Math.min(cfg.maxDelayMs, cfg.baseDelayMs * 2 ** Math.max(0, attempt - 1));
  const jitter = 0.8 + 0.4 * Math.min(1, Math.max(0, random()));
  return Math.min(cfg.maxDelayMs, Math.round(raw * jitter));
}

/** Runs fn up to maxAttempts times. Retries only transient errors; the last error is rethrown unchanged. */
export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  cfg: Pick<SelfHealConfig, "maxAttempts" | "baseDelayMs" | "maxDelayMs">,
  deps: RetryDeps = {}
): Promise<{ value: T; attempts: number }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const random = deps.random ?? clockJitter;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= Math.max(1, cfg.maxAttempts); attempt++) {
    try {
      return { value: await fn(attempt), attempts: attempt };
    } catch (err) {
      lastErr = err;
      if (attempt >= cfg.maxAttempts || classifyError(err) !== "transient") break;
      const delayMs = backoffDelayMs(attempt, cfg, random);
      deps.onRetry?.({ attempt, delayMs, error: err });
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

export function boardState(rec: BoardRecord | undefined, cfg: Pick<SelfHealConfig, "quarantineAfter">): BoardState {
  if (!rec || rec.consecutiveFailures <= 0) return "healthy";
  return rec.consecutiveFailures >= cfg.quarantineAfter ? "quarantined" : "failing";
}

export type BoardDecision =
  | { action: "run"; state: BoardState; probe: boolean; reason: string }
  | { action: "skip"; state: "quarantined"; reason: string; nextProbeAt: string };

export function decideBoard(rec: BoardRecord | undefined, nowIso: string, cfg: SelfHealConfig): BoardDecision {
  const state = boardState(rec, cfg);
  if (state !== "quarantined") return { action: "run", state, probe: false, reason: state === "failing" ? "retrying a failing board" : "healthy" };
  const now = Date.parse(nowIso);
  const anchor = Date.parse(rec?.lastProbeAt || rec?.quarantinedAt || rec?.lastFailAt || "");
  const dueAt = Number.isFinite(anchor) ? anchor + cfg.probeEveryHours * 3600_000 : Number.NEGATIVE_INFINITY;
  if (!Number.isFinite(now) || now >= dueAt) return { action: "run", state, probe: true, reason: "re-probe of a quarantined board" };
  return { action: "skip", state: "quarantined", reason: "quarantined; next re-probe not due", nextProbeAt: new Date(dueAt).toISOString() };
}

export interface BoardOutcome {
  ok: boolean;
  error?: unknown;
  probe?: boolean;
}

export function nextRecord(prev: BoardRecord | undefined, outcome: BoardOutcome, nowIso: string, cfg: Pick<SelfHealConfig, "quarantineAfter">): BoardRecord {
  const p: BoardRecord = prev ?? { consecutiveFailures: 0 };
  if (outcome.ok) return { consecutiveFailures: 0, lastOkAt: nowIso, updatedAt: nowIso };
  const failures = p.consecutiveFailures + 1;
  const msg = outcome.error instanceof Error ? outcome.error.message : String(outcome.error ?? "unknown error");
  const rec: BoardRecord = {
    consecutiveFailures: failures,
    lastOkAt: p.lastOkAt,
    lastFailAt: nowIso,
    lastError: msg.slice(0, 200),
    updatedAt: nowIso,
  };
  if (failures >= cfg.quarantineAfter) {
    rec.quarantinedAt = p.quarantinedAt ?? nowIso;
    if (outcome.probe) rec.lastProbeAt = nowIso;
    else if (p.lastProbeAt) rec.lastProbeAt = p.lastProbeAt;
  }
  return rec;
}

/** A skipped quarantined board re-emits its record unchanged so state persists to the next run. */
export function carryForward(prev: BoardRecord, nowIso: string): BoardRecord {
  return { ...prev, updatedAt: nowIso };
}

/**
 * Newest record per board from ingest_runs rows (any order). Reads per_source_counts.coverage.board_health only.
 * Malformed entries are ignored (fail open: that board runs).
 */
export function readBoardHistory(runs: unknown[]): Record<string, BoardRecord> {
  const out: Record<string, BoardRecord> = {};
  for (const run of Array.isArray(runs) ? runs : []) {
    const psc = (run as { per_source_counts?: unknown } | null)?.per_source_counts as { coverage?: { board_health?: unknown } } | undefined;
    const bh = psc?.coverage?.board_health;
    if (!bh || typeof bh !== "object" || Array.isArray(bh)) continue;
    for (const [id, raw] of Object.entries(bh as Record<string, unknown>)) {
      const r = raw as Partial<BoardRecord> | null;
      if (!r || typeof r !== "object" || typeof r.consecutiveFailures !== "number" || !Number.isFinite(r.consecutiveFailures) || r.consecutiveFailures < 0) continue;
      const at = Date.parse(r.updatedAt || "");
      const have = out[id];
      const haveAt = have ? Date.parse(have.updatedAt || "") : Number.NEGATIVE_INFINITY;
      if (!have || (Number.isFinite(at) ? at : Number.NEGATIVE_INFINITY) > haveAt) out[id] = r as BoardRecord;
    }
  }
  return out;
}

export interface BoardHealthRow {
  boardId: string;
  state: BoardState;
  consecutiveFailures: number;
  lastOkAt?: string;
  lastFailAt?: string;
  lastError?: string;
  quarantinedAt?: string;
  nextProbeAt?: string;
}

/** Red rows only (failing or quarantined), each independent of every other board. Healthy boards are not listed. */
export function redBoards(history: Record<string, BoardRecord>, cfg: SelfHealConfig): BoardHealthRow[] {
  const rows: BoardHealthRow[] = [];
  for (const [boardId, rec] of Object.entries(history)) {
    const state = boardState(rec, cfg);
    if (state === "healthy") continue;
    const anchor = Date.parse(rec.lastProbeAt || rec.quarantinedAt || "");
    rows.push({
      boardId,
      state,
      consecutiveFailures: rec.consecutiveFailures,
      lastOkAt: rec.lastOkAt,
      lastFailAt: rec.lastFailAt,
      lastError: rec.lastError,
      quarantinedAt: rec.quarantinedAt,
      nextProbeAt: state === "quarantined" && Number.isFinite(anchor) ? new Date(anchor + cfg.probeEveryHours * 3600_000).toISOString() : undefined,
    });
  }
  return rows.sort((a, b) => b.consecutiveFailures - a.consecutiveFailures || a.boardId.localeCompare(b.boardId));
}

/**
 * Isolated board runner: every board runs to completion regardless of other boards' throws.
 * Returns one outcome per board; never rejects because of a board.
 */
export async function runBoardsIsolated<B>(
  boards: B[],
  runOne: (board: B, index: number) => Promise<void>,
  concurrency: number
): Promise<Array<{ index: number; ok: boolean; error?: unknown }>> {
  const results: Array<{ index: number; ok: boolean; error?: unknown }> = new Array(boards.length);
  let next = 0;
  const worker = async () => {
    while (next < boards.length) {
      const i = next++;
      try {
        await runOne(boards[i], i);
        results[i] = { index: i, ok: true };
      } catch (error) {
        results[i] = { index: i, ok: false, error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, boards.length || 1)) }, worker));
  return results;
}
