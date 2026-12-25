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
 * completeness_reason, and a failed fetch lands with zero mapped jobs. Which reasons count as a
 * failed read is FAILED_READ_REASONS, imported rather than repeated: this was the third place the
 * vocabulary lived, and a local "page_error" check here silently dropped every rate-limited board
 * the moment the Python lane began recording a measured 429 as page_rate_limited. An enabled
 * target that keeps being refused is exactly what this guard is for.
 */

import { FAILED_READ_REASONS } from "../../src/lib/ingestion/fetchEvidence";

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

/**
 * Attempts a target needs before its record means anything.
 *
 * 26 Dec: this was a failure COUNT (two failures in 24 h), which could not fire on the boards that
 * matter. Measured over seven days, `recruitee:ace` failed 6 of 6 attempts, `lever:jobgether` 7 of 7
 * and `ashby:lendable` 6 of 6 - and because a board is attempted roughly once a day, each showed one
 * failure inside a 24-hour window and never reached two. A 100%-failing board was invisible to a rule
 * that counted failures inside a window shorter than its attempt interval.
 *
 * The rule is now a rate over the window: at least this many attempts, and every one of them failed.
 * The label a human reads says "failed on every attempt", never "dead", because it is not the same
 * thing: `lever:jobgether` fails every attempt while returning HTTP 200 with 30 MB of postings.
 */
export const DEAD_TARGET_MIN_ATTEMPTS = 3;

const keyOf = (source: string, board: string) => `${String(source).trim()}:${String(board).trim()}`.toLowerCase();

/**
 * Enabled targets whose fetches kept failing. A disabled target is not reported: the entry should be
 * removed instead, and until it is, a switched-off entry must not page anyone.
 */
export function findDeadEnabledTargets(
  evidence: FetchEvidenceRow[],
  targets: ScheduledTarget[],
  minAttempts: number = DEAD_TARGET_MIN_ATTEMPTS
): DeadTarget[] {
  const byKey = new Map<string, ScheduledTarget>();
  for (const t of targets) byKey.set(keyOf(t.type, t.target), t);

  // Attempts, not just failures: the rule is a rate, so every row for the board counts.
  const seen = new Map<string, { attempts: number; failures: number; lastFailureAt: string }>();
  for (const row of evidence) {
    const k = keyOf(row.source, row.board);
    const cur = seen.get(k) ?? { attempts: 0, failures: 0, lastFailureAt: "" };
    cur.attempts += 1;
    if (FAILED_READ_REASONS.has(row.completeness_reason ?? "")) {
      cur.failures += 1;
      if (row.created_at > cur.lastFailureAt) cur.lastFailureAt = row.created_at;
    }
    seen.set(k, cur);
  }

  const dead: DeadTarget[] = [];
  for (const [k, s] of seen) {
    if (s.attempts < minAttempts) continue;
    if (s.failures !== s.attempts) continue; // one success means the target works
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

/**
 * The names, as GitHub workflow annotations.
 *
 * 2026-12-16: the gate went red on [DEAD-TARGET-ALERT] and could not say which boards. The names went to the step log
 * and to an alert email whose Apps Script pair is not configured, and the log is exactly what the reader on the other
 * side cannot open - so a red gate that names nothing is the state this gate exists to prevent. Annotations are part
 * of the run object, readable without log access, so one line per target puts the names where they can be read.
 *
 * Only the reporting changes: `dead` is what the probe found gone, `newDead` is the subset the gate already fails on,
 * so a newly dead target is an error line and a baseline entry that is still gone is a warning line. The exit code is
 * decided by the caller exactly as before.
 */
export type DeadTargetAnnotation = { level: "warning" | "error"; message: string };

export function deadTargetAnnotations(dead: DeadTarget[], newDead: DeadTarget[]): DeadTargetAnnotation[] {
  const fresh = new Set(newDead.map((d) => d.id));
  return dead.map((d) => {
    const isNew = fresh.has(d.id);
    return {
      level: isNew ? ("error" as const) : ("warning" as const),
      message: `${
        isNew
          ? "[DEAD-TARGET-ALERT] enabled target that failed on every attempt"
          : "[DEAD-TARGET-BASELINE] enabled target that failed on every attempt, already in the baseline"
      }: ${d.id} (${d.source}/${d.board}) - ${d.failures} failed attempts, last ${d.lastFailureAt}`,
    };
  });
}

/**
 * A workflow command, escaped per GitHub's rules: the message is one line, and a board id may carry % or a newline.
 * Anything unescaped after `::` ends the annotation early and the rest is dropped, which would lose the names again.
 */
export function annotationLine(a: DeadTargetAnnotation): string {
  const message = a.message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  return `::${a.level}::${message}`;
}
