/**
 * The database record of a bulk category rewrite (migration 20261213a, public.category_rewrite_runs).
 *
 * Why this exists: on 13 Dec the 'other' bucket read 214,138 against a 239,130 measurement taken eleven hours earlier,
 * and nothing could attribute the ~28,600-row drop - the rules account for ~0.1% of that bucket, and a rewrite that
 * leaves no record is indistinguishable from a bad measurement. A category count is only as trustworthy as the events
 * that move it, so every bulk rewrite writes one row: who, what, over what window, how much it looked at, how much it
 * changed, and the distribution before and after.
 *
 * Two rules the implementation has to keep:
 *  - Bookkeeping never blocks a DRY run. A missing table (migration not applied yet) must not stop a dry run, so the
 *    helpers warn instead of throwing there. But they must not be silent either - silence is the failure this exists
 *    for. On 2 Jan 2027 it happened for real: the first --apply of scripts/apply-job-function-subject-rules.ts moved
 *    1,111 jobs and left no row - the newest row in the table was still from 13 Dec - and the run itself looked clean.
 *    A failed insert is the only way this code produces no row, and its whole trace was one warn line.
 *  - An --apply run cannot start without its row. If the record cannot be opened, the run refuses to touch a single
 *    job and says why, because a rewrite that moved rows and left no record is exactly the state this table exists to
 *    make impossible. A dry run keeps the old behaviour: it changes nothing, so a missing record costs nothing.
 *  - A run that dies is recorded as failed, not left 'running'. The schema has a 'failed' state for exactly this, and
 *    a table that can only ever say "running" or "completed" cannot tell a crash from a job still going. That is why
 *    the body runs inside withRecordedRun rather than beside a pair of calls: the close is in a finally-equivalent
 *    path, not on the happy path only.
 */

export type RewriteMode = "dry" | "apply";

export interface RewriteStart {
  /** The script or job that is doing the rewrite, e.g. 'scripts/backfill-job-category.ts'. */
  actor: string;
  mode: RewriteMode;
  /** Category distribution before the run, as returned by job_category_counts. */
  before: Record<string, number>;
  /** What decided the new values. Left out, the table's own default stands. */
  classifier?: string;
  startAfter?: string | null;
  rowLimit?: number | null;
}

/** Insert the run row. Returns its id, or null when the table is missing or the insert failed. */
export async function recordRunStart(supabase: any, start: RewriteStart): Promise<string | null> {
  try {
    const { data, error } = await supabase
      .from("category_rewrite_runs")
      .insert({
        actor: start.actor,
        commit_sha: process.env.GITHUB_SHA || null,
        mode: start.mode,
        ...(start.classifier ? { classifier: start.classifier } : {}),
        start_after: start.startAfter || null,
        row_limit: start.rowLimit === undefined ? null : start.rowLimit,
        before_counts: start.before,
      })
      .select("id")
      .single();
    if (error) {
      console.warn(`category_rewrite_runs: this run is NOT recorded (${error.message}); apply 20261213a to record it.`);
      return null;
    }
    return (data && data.id) || null;
  } catch (err) {
    console.warn(`category_rewrite_runs: this run is NOT recorded (${err instanceof Error ? err.message : String(err)})`);
    return null;
  }
}

/**
 * Close the run row. Returns whether the close landed, so an --apply caller can refuse to call itself finished when it
 * did not. A failed close still never throws from here: the caller decides, because a close that fails while the body
 * is already throwing must not replace the body's error with its own.
 */
export async function recordRunEnd(
  supabase: any,
  runId: string | null,
  patch: Record<string, unknown>
): Promise<boolean> {
  if (!runId) return false;
  try {
    const { error } = await supabase
      .from("category_rewrite_runs")
      .update({ finished_at: new Date().toISOString(), ...patch })
      .eq("id", runId);
    if (error) {
      console.warn(`category_rewrite_runs: end of run not recorded (${error.message})`);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`category_rewrite_runs: end of run not recorded (${err instanceof Error ? err.message : String(err)})`);
    return false;
  }
}

/**
 * Run a rewrite body with its record open around it: started before, closed as failed when the body throws, and left
 * for the body to close as completed when it returns. The error is rethrown, so the caller still decides the exit.
 */
export async function withRecordedRun<T>(
  supabase: any,
  start: RewriteStart,
  body: (runId: string | null) => Promise<T>
): Promise<T> {
  const runId = await recordRunStart(supabase, start);
  // An --apply that cannot be recorded does not run. The row is the only thing that can explain a category count
  // afterwards, so a rewrite that moves rows without one is the failure the table exists to prevent, and the warn
  // above is too quiet to stop it: on 2 Jan 2027 an apply of 1,111 jobs left no row and nothing failed.
  if (!runId && start.mode === "apply") {
    throw new Error(
      "category_rewrite_runs: refusing to --apply without its ledger row. " +
        "Nothing has been changed. Check that migration 20261213a is applied and that the service-role key can insert " +
        "into public.category_rewrite_runs (the warn line above carries the database's own message), then run again. " +
        "A dry run still works without it."
    );
  }
  if (runId) console.log(`category_rewrite_runs: ${runId}`);
  try {
    return await body(runId);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await recordRunEnd(supabase, runId, { status: "failed", error: message });
    throw err;
  }
}
