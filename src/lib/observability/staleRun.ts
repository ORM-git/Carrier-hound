/**
 * When a row that says `running` stops being evidence of work in progress.
 *
 * Two readers ask that question and must give the same answer: the source-health gate (is a run in flight, or is the
 * newest thing a row a dead process left open?) and `backfill-scoring-inputs.yml` (may a backfill start, or would it
 * write while an ingest is mid-run?). Before this module each had its own idea, or none: the gate treated every
 * `running` row as live forever, and the backfill refused to start on any of them, so a run killed at its timeout
 * blocked the backfill until something else closed the row.
 *
 * THE BOUND COMES FROM THE JOB TIMEOUT, NOT THE IN-CODE DEADLINE. `.github/workflows/ingest.yml` gives the job 120
 * minutes and the code inside it stops starting sources at 100, then spends the rest writing what it fetched. A run at
 * 121 minutes is still alive and must still block a backfill, so the bound is the job timeout plus a margin: nothing
 * legitimate is running at 135 minutes, and nothing legitimate is called stale at 121.
 *
 * This is deliberately NOT the same number as `closeStaleRunRows`'s 180 minutes in `scripts/ingest.ts`. That one
 * decides when to WRITE a closing row, and it is allowed to be conservative because a wrong close loses a run's
 * record. This one decides whether to READ a row as live, and it has to be tight enough that a dead run stops
 * blocking work. Both are stated here so the next person does not reconcile them by guessing.
 */
export const RUN_JOB_TIMEOUT_MINUTES = 120;

/** Enough for a job that is writing its final row when the clock passes the timeout. */
export const STALE_RUN_MARGIN_MINUTES = 15;

/** A `running` row older than this is not evidence of work in progress. */
export const STALE_RUN_MINUTES = RUN_JOB_TIMEOUT_MINUTES + STALE_RUN_MARGIN_MINUTES;

/** The instant before which a `running` row counts as stale. */
export function staleRunningCutoff(now: Date = new Date()): Date {
  return new Date(now.getTime() - STALE_RUN_MINUTES * 60_000);
}

/**
 * A row is stale when it says `running`, carries no finish, and started before the cutoff.
 *
 * A row with an unparseable `started_at` is NOT stale: it cannot be shown to be old, and calling it stale on a parse
 * failure is the same class of guess as calling a slow board dead.
 */
export function isStaleRunningRow(
  row: { status?: string | null; started_at?: string | null; finished_at?: string | null } | null | undefined,
  now: Date = new Date()
): boolean {
  if (!row) return false;
  if (String(row.status ?? "") !== "running") return false;
  if (row.finished_at) return false;
  const started = Date.parse(String(row.started_at ?? ""));
  if (!Number.isFinite(started)) return false;
  return started < staleRunningCutoff(now).getTime();
}

/** The rows that are still evidence of work in progress, and the ones that are not, in one place. */
export function partitionRunningRows<T extends { status?: string | null; started_at?: string | null; finished_at?: string | null }>(
  rows: readonly T[] | null | undefined,
  now: Date = new Date()
): { live: T[]; stale: T[] } {
  const live: T[] = [];
  const stale: T[] = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (isStaleRunningRow(row, now)) stale.push(row);
    else live.push(row);
  }
  return { live, stale };
}
