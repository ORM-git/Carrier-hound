/**
 * Row 20 DB writer for job_locations (probe-gated by the caller). Upserts the current location set per job, then
 * demotes any older primary row so each job keeps exactly one primary. Never throws into the job write path.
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
    let written = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      const { error } = await supabase.from("job_locations").upsert(part, { onConflict: "job_id,location" });
      if (error) return { written, demoted: 0, error: error.message };
      written += part.length;
    }
    // One primary per job: find rows still flagged primary that are not this run's primary, and demote them.
    const primaryByJob = new Map<string, string>();
    for (const r of rows) if (r.is_primary) primaryByJob.set(r.job_id, r.location);
    const jobIds = Array.from(primaryByJob.keys());
    let demoted = 0;
    for (let i = 0; i < jobIds.length; i += CHUNK) {
      const ids = jobIds.slice(i, i + CHUNK);
      const { data, error } = await supabase.from("job_locations").select("job_id, location").in("job_id", ids).eq("is_primary", true);
      if (error) return { written, demoted, error: error.message };
      for (const row of data ?? []) {
        if (primaryByJob.get(row.job_id) !== row.location) {
          const { error: uErr } = await supabase.from("job_locations").update({ is_primary: false }).eq("job_id", row.job_id).eq("location", row.location);
          if (uErr) return { written, demoted, error: uErr.message };
          demoted++;
        }
      }
    }
    return { written, demoted };
  } catch (e) {
    return { written: 0, demoted: 0, error: (e as Error)?.message || String(e) };
  }
}
