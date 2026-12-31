/**
 * Row 20 DB writer for job_locations (probe-gated by the caller). Demotes any older primary row, then upserts the current
 * location set per job, so each job keeps exactly one primary. Never throws into the job write path.
 *
 * Demote first (26 Dec 2026). It used to upsert first and demote after, so whenever a job's primary location changed -
 * the normal path, not an edge - the job carried two primary rows between the two statements, and a partial unique index
 * on job_locations (job_id) WHERE is_primary could never be built while that window existed. These are separate
 * PostgREST calls with no transaction, so the order closes the two-primary window but opens a zero-primary one: between
 * the demote and the upsert a job whose primary moved has no primary row. Nothing in this repo reads is_primary (the
 * filters read jobs.remote_scope and jobs.location, src/lib/jobs/jobFilters.ts), so no reader here sees that window. If
 * the upsert then fails, the job stays at zero primaries until its next write; the error is returned as before.
 */
import { jobLocationRows, type JobLocationInput, type JobLocationRow } from "../../src/lib/jobs/jobLocationRows";

const CHUNK = 500;

export async function writeJobLocations(
  supabase: any,
  items: Array<{ jobId: string; job: JobLocationInput }>,
  nowIso: string = new Date().toISOString()
): Promise<{ written: number; demoted: number; error?: string }> {
  try {
    // Dedupe by job_id + location: the same pair twice in one upsert fails the whole statement. First row wins,
    // but a primary flag from any duplicate is kept (and only one primary per job survives).
    const byKey = new Map<string, JobLocationRow>();
    for (const it of items) {
      for (const r of jobLocationRows(it.job, it.jobId, nowIso)) {
        const k = `${r.job_id}\u0000${r.location}`;
        const prev = byKey.get(k);
        if (!prev) byKey.set(k, { ...r });
        else if (r.is_primary) prev.is_primary = true;
      }
    }
    const rows: JobLocationRow[] = Array.from(byKey.values());
    const seenPrimary = new Set<string>();
    for (const r of rows) {
      if (!r.is_primary) continue;
      if (seenPrimary.has(r.job_id)) r.is_primary = false;
      else seenPrimary.add(r.job_id);
    }
    if (rows.length === 0) return { written: 0, demoted: 0 };
    // The incoming primary per job, taken from the rows this call is about to write, not from the table: the demote
    // runs before those rows exist.
    const primaryByJob = new Map<string, string>();
    for (const r of rows) if (r.is_primary) primaryByJob.set(r.job_id, r.location);
    const jobIds = Array.from(primaryByJob.keys());
    let demoted = 0;
    for (let i = 0; i < jobIds.length; i += CHUNK) {
      const ids = jobIds.slice(i, i + CHUNK);
      const { data, error } = await supabase.from("job_locations").select("job_id, location").in("job_id", ids).eq("is_primary", true);
      if (error) return { written: 0, demoted, error: error.message };
      for (const row of data ?? []) {
        if (primaryByJob.get(row.job_id) !== row.location) {
          const { error: uErr } = await supabase.from("job_locations").update({ is_primary: false }).eq("job_id", row.job_id).eq("location", row.location);
          if (uErr) return { written: 0, demoted, error: uErr.message };
          demoted++;
        }
      }
    }
    let written = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const { error } = await supabase.from("job_locations").upsert(part, { onConflict: "job_id,location" });
      if (error) return { written, demoted, error: error.message };
      written += part.length;
    }
    return { written, demoted };
  } catch (e) {
    return { written: 0, demoted: 0, error: (e as Error)?.message || String(e) };
  }
}
