/**
 * Row 25 retention step for public.raw_source_snapshots (migration 20261130a, NOT APPLIED).
 * Called by scripts/retention-cron.ts. Deletes nothing itself: the SQL function deletes ONLY expired
 * snapshot rows, at most batch_size per call, and dry_run defaults to true.
 */
export type SnapshotPurgeRow = { cutoff: string; rows_matched: number; rows_deleted: number };

/** Row 25 (20261130a): off unless RAW_SOURCE_SNAPSHOTS_ENABLED=true; fail-open, never fails the cron run. */
export async function purgeRawSourceSnapshots(
  supabase: { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: { message: string } | null }>; from: (t: string) => any },
  dry: boolean,
  env: Record<string, string | undefined> = process.env
): Promise<"disabled" | "not_applied" | "failed" | "ok"> {
  if (env.RAW_SOURCE_SNAPSHOTS_ENABLED !== "true") return "disabled";
  const started = Date.now();
  const log = async (row: Record<string, unknown>) => {
    try {
      await supabase.from("cron_run_logs").insert({
        job_type: "raw_snapshot_purge",
        started_at: new Date(started).toISOString(),
        completed_at: new Date().toISOString(),
        ...row,
      });
    } catch (logErr) {
      console.warn(`- cron_run_logs insert failed (non-fatal): ${logErr}`);
    }
  };
  const { data, error } = await supabase.rpc("purge_raw_source_snapshots", { dry_run: dry, batch_size: 1000 });
  if (error) {
    if (/could not find|does not exist|function|PGRST202/i.test(error.message)) {
      console.log("- Skipping raw snapshot purge: purge_raw_source_snapshots is not applied yet (migration 20261130a).");
      return "not_applied";
    }
    console.warn(`- Raw snapshot purge RPC error (non-fatal): ${error.message}`);
    await log({ status: "failed", error_message: error.message.slice(0, 500) });
    return "failed";
  }
  const r = ((data || []) as SnapshotPurgeRow[])[0];
  if (r) console.log(`Raw snapshots:   matched=${r.rows_matched}  deleted=${r.rows_deleted}  cutoff=${r.cutoff}`);
  await log({ status: "success", metadata: { dry_run: dry, results: data } });
  return "ok";
}

