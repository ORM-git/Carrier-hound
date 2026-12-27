/**
 * Row 20: one job_locations row per source-stated location of a vacancy (table 20261206k, applied in prod).
 * Source-stated only: locations come from the adapter's explicit `locations` array (primary first), else the single
 * jobs.location string. Nothing is split out of free text. Exactly one row per job is primary.
 * work_model comes from the job's own remote_scope; 'any' or missing is 'unknown', and unknown never means remote.
 * country_code is set only on the primary row, and only from the job's own two-letter country_code.
 */
export interface JobLocationRow {
  job_id: string;
  location: string;
  country_code: string | null;
  work_model: "remote" | "onsite" | "hybrid" | "unknown";
  is_primary: boolean;
  source: string | null;
  last_seen_at: string;
}

export interface JobLocationInput {
  source?: string | null;
  location?: string | null;
  locations?: string[] | null;
  remote_scope?: string | null;
  country_code?: string | null;
}

const MAX_LOCATIONS = 25;
const MAX_LEN = 200;

function norm(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
}

export function jobLocationRows(job: JobLocationInput, jobId: string, nowIso: string): JobLocationRow[] {
  const raw = Array.isArray(job.locations) && job.locations.length > 0 ? job.locations : [job.location];
  const seen = new Set<string>();
  const locs: string[] = [];
  for (const r of raw) {
    const l = norm(r).slice(0, MAX_LEN);
    if (!l || l.toLowerCase() === "unspecified") continue;
    const k = l.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    locs.push(l);
    if (locs.length >= MAX_LOCATIONS) break;
  }
  const scope = job.remote_scope;
  const work_model: JobLocationRow["work_model"] = scope === "remote" || scope === "onsite" || scope === "hybrid" ? scope : "unknown";
  const cc = typeof job.country_code === "string" && /^[A-Z]{2}$/.test(job.country_code.trim()) ? job.country_code.trim() : null;
  return locs.map((location, i) => ({
    job_id: jobId,
    location,
    country_code: i === 0 ? cc : null,
    work_model,
    is_primary: i === 0,
    source: job.source ?? null,
    last_seen_at: nowIso,
  }));
}
