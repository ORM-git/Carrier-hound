// Admin pause/resume for job sources (ATS types such as greenhouse, lever).
// Rules: a paused type is skipped by ingest at run start. ANY problem reading the table (missing table, network, bad rows) means
// nothing is paused, so this can never block a run by accident. Admin writes are audit-first and fail closed (see the route).
export const ATS_TYPE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
export const REASON_MAX = 300;
export const CONTROLS_READ_TIMEOUT_MS = 5_000;

export interface SourceControlRow { ats_type: string; paused: boolean; reason: string | null; updated_by: string | null; updated_at: string | null }
export interface BoardRow { ats_type: string | null; enabled: boolean | null; failure_count: number | null; last_success_at: string | null; last_job_count: number | null }
export interface SourceSummary {
  atsType: string; boards: number; enabledBoards: number; disabledBoards: number; failingBoards: number;
  lastSuccessAt: string | null; lastJobCount: number;
  paused: boolean; reason: string | null; pausedAt: string | null; pausedBy: string | null;
}

export function validateAtsType(raw: unknown): string | undefined {
  return typeof raw === "string" && ATS_TYPE_RE.test(raw) ? raw : undefined;
}

export function cleanReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.replace(/\s+/g, " ").trim();
  return t.length > 0 && t.length <= REASON_MAX ? t : undefined;
}

/** Returns the set of paused ats types. Never throws; any failure yields an empty set (nothing paused). */
export async function loadPausedSources(client: any): Promise<Set<string>> {
  const out = new Set<string>();
  try {
    if (!client || typeof client.from !== "function") return out;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const res: any = await Promise.race([
      client.from("source_controls").select("ats_type,paused").eq("paused", true),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: "timeout" } }), CONTROLS_READ_TIMEOUT_MS); }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
    const rows = res && !res.error && Array.isArray(res.data) ? res.data : [];
    for (const r of rows) {
      const t = validateAtsType(r?.ats_type);
      if (t && r?.paused === true) out.add(t);
    }
  } catch {
    out.clear();
  }
  return out;
}

/** Splits sources into those that run and those skipped because their type is paused. Comparison is case-insensitive on type. */
export function partitionPaused<T extends { type: string }>(sources: T[], paused: Set<string>): { run: T[]; skipped: T[] } {
  if (paused.size === 0) return { run: sources, skipped: [] };
  const run: T[] = [];
  const skipped: T[] = [];
  for (const s of sources) (paused.has(String(s.type).toLowerCase()) ? skipped : run).push(s);
  return { run, skipped };
}

/** Groups boards by ats type and joins the pause state. A paused type with no boards still appears. */
export function summarizeSources(boards: BoardRow[], controls: SourceControlRow[]): SourceSummary[] {
  const map = new Map<string, SourceSummary>();
  const blank = (atsType: string): SourceSummary => ({
    atsType, boards: 0, enabledBoards: 0, disabledBoards: 0, failingBoards: 0, lastSuccessAt: null, lastJobCount: 0,
    paused: false, reason: null, pausedAt: null, pausedBy: null,
  });
  for (const b of boards) {
    const t = validateAtsType(String(b.ats_type ?? "").toLowerCase());
    if (!t) continue;
    const s = map.get(t) ?? blank(t);
    s.boards++;
    if (b.enabled === false) s.disabledBoards++; else s.enabledBoards++;
    if ((b.failure_count ?? 0) > 0) s.failingBoards++;
    s.lastJobCount += Number(b.last_job_count) || 0;
    if (b.last_success_at && (!s.lastSuccessAt || b.last_success_at > s.lastSuccessAt)) s.lastSuccessAt = b.last_success_at;
    map.set(t, s);
  }
  for (const c of controls) {
    const t = validateAtsType(c.ats_type);
    if (!t) continue;
    const s = map.get(t) ?? blank(t);
    s.paused = c.paused === true;
    s.reason = c.reason ?? null;
    s.pausedAt = c.updated_at ?? null;
    s.pausedBy = c.updated_by ?? null;
    map.set(t, s);
  }
  return Array.from(map.values()).sort((a, b) => Number(b.paused) - Number(a.paused) || b.boards - a.boards || a.atsType.localeCompare(b.atsType));
}
