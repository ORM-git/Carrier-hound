/**
 * Row 80 guarded-expiry consumer (source-only prep, inert). Reads persisted evidence and seen-set summaries
 * (owner SQL 20261201d/f/h, all HELD) and decides which active jobs of ONE board may be closed.
 * Closure means status='expired', is_active=false (closed-inactive, same as cleanup.ts). Never a physical delete.
 *
 * A job may expire only if ALL hold:
 *  - the newest N fetches of the board each have: evidence complete, provider-proven completeness
 *    (reason all_pages_ok_total_matches; NOT single_response_source), a persisted summary with
 *    seen_set_complete = true, and a loaded seen set whose size equals the summary's persisted count;
 *  - the job is absent from every one of those N seen sets;
 *  - the job existed before the oldest of those N fetches started (no "too new" job);
 *  - the N fetches span at least minSpanHours (not N runs in one burst);
 *  - the existing 7-day unseen safety also holds (last_seen_at older than unseenDays);
 *  - the board's mass-drop guard passes (never close more than maxExpireFraction of its active jobs).
 * Any veto keeps the job active. A missing summary, incomplete evidence, an unattributed set or an
 * adapter without provider-proven completeness breaks the streak (shields), exactly like evaluateExpiry.
 * N is a PROPOSAL (default 5), not approved policy. dryRun defaults to true and writes nothing.
 */
import { evaluateExpiry, type BoardFetchRecord } from "./expiryPolicy";
import { buildSourceId } from "../jobs/highVolumeEnrichment";
import { buildLifecycleEvent } from "./lifecycleEvents";
import { persistLifecycleEvent, type LifecycleRpcClient } from "./persistLifecycleEvent";

/** PROPOSED, not policy: consecutive qualifying fetches. Owner decides (N=3 is NOT approved). */
export const PROPOSED_EXPIRY_N = 5;
export const PROPOSED_MIN_SPAN_HOURS = 48;
export const PROPOSED_MAX_EXPIRE_FRACTION = 0.3;
export const PROVEN_COMPLETENESS_REASON = "all_pages_ok_total_matches";

export interface EvidenceRow { id: string; started_at: string; finished_at: string; complete: boolean; completeness_reason: string }
export interface SummaryRow { fetch_id: string; seen_set_complete: boolean; seen_events_persisted: number }
export interface FetchWindow {
  evidence: EvidenceRow[]; // any order
  summaries: SummaryRow[];
  /** fetchId -> job ids seen in that fetch, as loaded. */
  seen: Record<string, string[]>;
}
export interface CandidateJob { id: string; last_seen_at: string | null; discovered_at: string | null }

export type Veto =
  | "no_fetch_window" | "too_few_fetches" | "missing_summary" | "evidence_incomplete" | "completeness_not_provider_proven"
  | "seen_set_incomplete" | "seen_set_load_mismatch" | "span_too_short";

export interface QualifyResult { ok: boolean; vetoes: Veto[]; fetchIds: string[]; records: BoardFetchRecord[] }

export interface ConsumerOptions {
  n?: number; minSpanHours?: number; unseenDays?: number; maxExpireFraction?: number; now?: Date;
}

/** Newest-N window, each fetch checked against every veto. The window is NOT filtered: a bad fetch inside it vetoes. */
export function qualifyWindow(w: FetchWindow | null, opts: ConsumerOptions = {}): QualifyResult {
  const n = Math.max(1, Math.floor(opts.n ?? PROPOSED_EXPIRY_N));
  const minSpan = opts.minSpanHours ?? PROPOSED_MIN_SPAN_HOURS;
  const none = (v: Veto): QualifyResult => ({ ok: false, vetoes: [v], fetchIds: [], records: [] });
  if (!w || w.evidence.length === 0) return none("no_fetch_window");
  const newest = [...w.evidence].sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at)).slice(0, n);
  if (newest.length < n) return none("too_few_fetches");
  const vetoes = new Set<Veto>();
  const records: BoardFetchRecord[] = [];
  for (const e of newest) {
    const s = w.summaries.find((x) => x.fetch_id === e.id);
    const seen = w.seen[e.id];
    let good = true;
    if (!s) { vetoes.add("missing_summary"); good = false; }
    if (e.complete !== true) { vetoes.add("evidence_incomplete"); good = false; }
    if (e.completeness_reason !== PROVEN_COMPLETENESS_REASON) { vetoes.add("completeness_not_provider_proven"); good = false; }
    if (s && s.seen_set_complete !== true) { vetoes.add("seen_set_incomplete"); good = false; }
    if (s && (!seen || seen.length !== s.seen_events_persisted)) { vetoes.add("seen_set_load_mismatch"); good = false; }
    records.push({ fetchId: e.id, finishedAt: e.finished_at, complete: good, seenJobKeys: good && seen ? seen : [] });
  }
  const first = Date.parse(newest[newest.length - 1].started_at), last = Date.parse(newest[0].finished_at);
  if (!(last - first >= minSpan * 3600_000)) vetoes.add("span_too_short");
  return { ok: vetoes.size === 0, vetoes: Array.from(vetoes), fetchIds: newest.map((e) => e.id), records };
}

export type JobVerdict = { jobId: string; expire: boolean; reason: string };
export interface Plan {
  qualified: QualifyResult;
  verdicts: JobVerdict[];
  toExpire: string[];
  massDropBlocked: boolean;
  evidenceFetchIds: string[];
}

export function planExpiry(w: FetchWindow | null, candidates: readonly CandidateJob[], opts: ConsumerOptions = {}): Plan {
  const now = opts.now ?? new Date();
  const unseenDays = opts.unseenDays ?? 7;
  const maxFrac = opts.maxExpireFraction ?? PROPOSED_MAX_EXPIRE_FRACTION;
  const q = qualifyWindow(w, opts);
  const verdicts: JobVerdict[] = [];
  if (!q.ok) {
    for (const c of candidates) verdicts.push({ jobId: c.id, expire: false, reason: `veto:${q.vetoes.join(",")}` });
    return { qualified: q, verdicts, toExpire: [], massDropBlocked: false, evidenceFetchIds: [] };
  }
  const oldestStart = Math.min(...(w as FetchWindow).evidence.filter((e) => q.fetchIds.includes(e.id)).map((e) => Date.parse(e.started_at)));
  const unseenCutoff = now.getTime() - unseenDays * 86400_000;
  const pending: string[] = [];
  for (const c of candidates) {
    const born = c.discovered_at ? Date.parse(c.discovered_at) : NaN;
    if (!(born <= oldestStart)) { verdicts.push({ jobId: c.id, expire: false, reason: "too_new_or_unknown_first_seen" }); continue; }
    const seenAt = c.last_seen_at ? Date.parse(c.last_seen_at) : NaN;
    if (!(seenAt < unseenCutoff)) { verdicts.push({ jobId: c.id, expire: false, reason: "seven_day_safety" }); continue; }
    const d = evaluateExpiry(q.records, c.id, q.records.length);
    if (d.decision === "expire") { pending.push(c.id); verdicts.push({ jobId: c.id, expire: true, reason: `absent_${d.completeMisses}_complete_fetches` }); }
    else verdicts.push({ jobId: c.id, expire: false, reason: d.reason });
  }
  if (candidates.length > 0 && pending.length > candidates.length * maxFrac) {
    return {
      qualified: q,
      verdicts: verdicts.map((v) => (v.expire ? { ...v, expire: false, reason: "mass_drop_guard" } : v)),
      toExpire: [], massDropBlocked: true, evidenceFetchIds: [],
    };
  }
  return { qualified: q, verdicts, toExpire: pending, massDropBlocked: false, evidenceFetchIds: q.fetchIds };
}

export interface ExpiryDb {
  from: (t: string) => any;
}
export interface ApplyResult { dryRun: boolean; wouldExpire: number; expired: number; updateFailed: number; eventFailed: number; log: string[] }

/**
 * Applies a plan. dryRun (default true) logs and writes nothing. When applying: close the job first
 * (only if it is still active), then append the 'expired' lifecycle event naming the evidence fetches.
 * Never deletes. Never throws.
 */
export async function applyExpiryPlan(db: ExpiryDb & LifecycleRpcClient, plan: Plan, o: { dryRun?: boolean; at?: string } = {}): Promise<ApplyResult> {
  const dryRun = o.dryRun !== false;
  const at = o.at ?? new Date().toISOString();
  const r: ApplyResult = { dryRun, wouldExpire: plan.toExpire.length, expired: 0, updateFailed: 0, eventFailed: 0, log: [] };
  for (const id of plan.toExpire) {
    if (dryRun) { r.log.push(`[DRY RUN] would expire ${id} (evidence ${plan.evidenceFetchIds.join(",")})`); continue; }
    try {
      const { data, error } = await db.from("jobs").update({ status: "expired", is_active: false }).eq("id", id).eq("is_active", true).select("id");
      if (error || !data || data.length !== 1) { r.updateFailed++; continue; }
      r.expired++;
      const ev = await persistLifecycleEvent(db, buildLifecycleEvent({ jobId: id, kind: "expired", at, evidenceFetchIds: plan.evidenceFetchIds, note: "guarded-expiry-consumer" }));
      if (!ev.ok) r.eventFailed++;
    } catch {
      r.updateFailed++;
    }
  }
  return r;
}

/** Same canonical id TS ingest and the Python pipeline write to jobs.source_id: "<vendor>:<board token>", both lowercased. */
export function boardSourceId(source: string, board: string): string {
  return buildSourceId(source, board);
}
const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => "\\" + c);

/** Loads the board window. Returns null on any read error or incomplete page (callers then veto everything). */
export async function loadFetchWindow(db: ExpiryDb, source: string, board: string, n: number = PROPOSED_EXPIRY_N, maxSeenRows = 200_000): Promise<FetchWindow | null> {
  try {
    const ev = await db.from("job_fetch_evidence").select("id, board, started_at, finished_at, complete, completeness_reason")
      .eq("source", source).ilike("board", escapeLike(board.trim())).order("finished_at", { ascending: false }).limit(n);
    if (ev.error || !ev.data) return null;
    // Evidence stores the bare token as configured (any case); jobs.source_id is lowercased. Match the board
    // case-insensitively, and drop anything that is not exactly the same token after lowercasing (no LIKE leakage).
    const evidence = (ev.data as (EvidenceRow & { board?: string })[]).filter((e) => e.board === undefined || e.board.trim().toLowerCase() === board.trim().toLowerCase());
    const ids = evidence.map((e) => e.id);
    if (ids.length === 0) return { evidence, summaries: [], seen: {} };
    const sm = await db.from("job_seen_set_summaries").select("fetch_id, seen_set_complete, seen_events_persisted").in("fetch_id", ids);
    if (sm.error || !sm.data) return null;
    const summaries = sm.data as SummaryRow[];
    const seen: Record<string, string[]> = {};
    let total = 0;
    for (const s of summaries) {
      const list: string[] = [];
      for (let from = 0; ; from += 1000) {
        const pg = await db.from("job_lifecycle_events").select("job_id").eq("kind", "seen").eq("fetch_id", s.fetch_id).order("job_id").range(from, from + 999);
        if (pg.error || !pg.data) return null;
        for (const row of pg.data as { job_id: string }[]) list.push(row.job_id);
        total += pg.data.length;
        if (total > maxSeenRows) return null;
        if (pg.data.length < 1000) break;
      }
      seen[s.fetch_id] = list;
    }
    return { evidence, summaries, seen };
  } catch {
    return null;
  }
}

/**
 * Active jobs of exactly this board. Matching is by jobs.source_id (buildSourceId(source, board)), case-insensitive, never by source alone:
 * a same-source job on another board is absent from this board's fetch and must never be a candidate.
 * Returns null on any read error or a page that may be truncated (callers then expire nothing).
 */
export async function loadCandidates(db: ExpiryDb, source: string, sourceId: string, max = 50_000): Promise<CandidateJob[] | null> {
  try {
    const out: CandidateJob[] = [];
    for (let from = 0; ; from += 1000) {
      const pg = await db.from("jobs").select("id, source_id, last_seen_at, discovered_at").eq("source", source).ilike("source_id", escapeLike(sourceId.trim())).eq("is_active", true).order("id").range(from, from + 999);
      if (pg.error || !pg.data) return null;
      // Python writes source_id with the raw seed token case, TS lowercases it. Match case-insensitively, then keep only
      // rows whose lowercased source_id is exactly the board's (no LIKE leakage to neighbour boards).
      const want = sourceId.trim().toLowerCase();
      for (const row of pg.data as (CandidateJob & { source_id?: string })[]) {
        if (typeof row.source_id !== "string" || row.source_id.trim().toLowerCase() !== want) continue;
        out.push({ id: row.id, last_seen_at: row.last_seen_at, discovered_at: row.discovered_at });
      }
      if (out.length > max) return null;
      if (pg.data.length < 1000) break;
    }
    return out;
  } catch {
    return null;
  }
}
