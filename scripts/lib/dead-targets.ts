/**
 * Dead scraper targets (issues-doc row 35).
 *
 * A target whose public API 404s on every fetch still runs on every ingest: it burns a request,
 * writes a source warning rather than a write error, so it never touches the gate, and it sits
 * silently because nothing fails. Three of them were found that way (Dapster on ashby, Exadel on
 * greenhouse with a placeholder board token, Liberate on greenhouse).
 *
 * The scheduled list itself requires every entry to be enabled (scripts/test-ingest-board-scale.ts),
 * so the fix for a dead target is to remove its entry, not to leave it in the list switched off:
 * a disabled entry in a list that is supposed to be enabled is a trap for the next person.
 *
 * The evidence is already collected: job_fetch_evidence records one row per board fetch with a
 * completeness_reason, and a failed fetch lands as "page_error" with zero mapped jobs. The HTTP
 * code is not stored, so this guard keys on the outcome, which is the thing that matters: an
 * enabled target that keeps failing.
 */

export type FetchEvidenceRow = {
  source: string;
  board: string;
  completeness_reason: string | null;
  created_at: string;
};

export type ScheduledTarget = {
  id: string;
  type: string;
  target: string;
  enabled?: boolean;
};

export type DeadTarget = {
  id: string;
  source: string;
  board: string;
  failures: number;
  lastFailureAt: string;
};

/** One failure can be a blip; two in the window is a target that is not working. */
export const DEAD_TARGET_MIN_FAILURES = 2;

const keyOf = (source: string, board: string) => `${String(source).trim()}:${String(board).trim()}`.toLowerCase();

/**
 * Enabled targets whose fetches kept failing. A disabled target is not reported: the entry should be
 * removed instead, and until it is, a switched-off entry must not page anyone.
 */
export function findDeadEnabledTargets(
  evidence: FetchEvidenceRow[],
  targets: ScheduledTarget[],
  minFailures: number = DEAD_TARGET_MIN_FAILURES
): DeadTarget[] {
  const byKey = new Map<string, ScheduledTarget>();
  for (const t of targets) byKey.set(keyOf(t.type, t.target), t);

  const seen = new Map<string, { failures: number; lastFailureAt: string }>();
  for (const row of evidence) {
    if (row.completeness_reason !== "page_error") continue;
    const k = keyOf(row.source, row.board);
    const cur = seen.get(k);
    if (!cur) seen.set(k, { failures: 1, lastFailureAt: row.created_at });
    else {
      cur.failures += 1;
      if (row.created_at > cur.lastFailureAt) cur.lastFailureAt = row.created_at;
    }
  }

  const dead: DeadTarget[] = [];
  for (const [k, s] of seen) {
    if (s.failures < minFailures) continue;
    const t = byKey.get(k);
    if (!t || t.enabled === false) continue;
    dead.push({ id: t.id, source: t.type, board: t.target, failures: s.failures, lastFailureAt: s.lastFailureAt });
  }
  return dead.sort((a, b) => b.failures - a.failures || a.id.localeCompare(b.id));
}

/**
 * Targets that started failing and are not in the baseline. The baseline is the set that was already
 * dead when the guard landed; anything outside it is new and must fail the gate, because a target
 * that 404s on every fetch is invisible otherwise: it writes a warning, not an error.
 */
export function findNewDeadTargets(dead: DeadTarget[], knownDead: string[]): DeadTarget[] {
  const known = new Set(knownDead.map((id) => String(id).trim()));
  return dead.filter((d) => !known.has(d.id));
}

/**
 * The baseline silences a target, so it has to be watched too: an entry whose board stopped failing
 * is either fixed or disabled, and leaving it in the file would silence that board if it broke
 * again. Every entry must still be a failing enabled target, or the gate asks for it to be removed.
 */
export function staleBaselineEntries(knownDead: string[], candidates: DeadTarget[]): string[] {
  const failingIds = new Set(candidates.map((c) => c.id));
  return knownDead.filter((id) => !failingIds.has(String(id).trim()));
}
