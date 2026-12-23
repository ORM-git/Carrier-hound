/**
 * Single-row cache of the job-function facet counts in public.job_function_facet_snapshot (service role only, id = 1).
 * Every call is best effort: a missing table, a missing or malformed row, a non-service key or any error is a miss
 * (read) or a no-op (write). The caller then serves the curated tree, with counts when the row is usable and without
 * them when it is not - never with counts it cannot trust.
 *
 * Why a row and not a query: the counts are one GROUP BY over the whole jobs table, measured live 23 Dec 2026 at
 * 9.2-9.8s on a cold colo, and they are identical for every reader. The vocabulary itself is not in here - it is a
 * definition that lives in the repo (data/jobright-job-function-taxonomy.json) - so this row carries only the numbers
 * that change.
 */
export const FACET_SNAPSHOT_TABLE = "job_function_facet_snapshot";
/** How long a row is worth serving without a rebuild. Ingest runs every two hours; this is the outer bound. */
export const FACET_SNAPSHOT_FRESH_MS = 12 * 60 * 60 * 1000;
/** The table CHECK is 262144 bytes; the writer stops short of it so a near-cap row is refused here, not by Postgres. */
const MAX_PAYLOAD_BYTES = 250_000;

/**
 * One counted facet row. The four fields are exactly what public.job_function_facet_counts returns; the shape is
 * declared here rather than imported so the refresh job and the route that reads the row do not have to ship together.
 */
export interface FacetSnapshotCount {
  category: string;
  section: string;
  pill: string | null;
  jobs: number;
}

export interface FacetSnapshot {
  rows: FacetSnapshotCount[];
  computedAt: number;
}

function asCount(value: any): FacetSnapshotCount | null {
  if (!value || typeof value !== "object") return null;
  const category = typeof value.category === "string" ? value.category.trim() : "";
  const section = typeof value.section === "string" ? value.section.trim() : "";
  if (!category || !section) return null;
  const pillRaw = value.pill;
  if (pillRaw !== null && pillRaw !== undefined && typeof pillRaw !== "string") return null;
  const pill = typeof pillRaw === "string" && pillRaw.trim() ? pillRaw.trim() : null;
  // The RPC returns bigint, which arrives as a number through the REST client and as a string from some drivers;
  // a count that is neither is a malformed row, not a zero.
  const jobs = typeof value.jobs === "string" ? Number(value.jobs) : value.jobs;
  if (typeof jobs !== "number" || !Number.isFinite(jobs) || jobs < 0) return null;
  return { category, section, pill, jobs: Math.round(jobs) };
}

/** The rows, or null when the payload is not a usable snapshot. An empty snapshot is a miss, not an empty sheet. */
export function usableSnapshotRows(value: any): FacetSnapshotCount[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: FacetSnapshotCount[] = [];
  for (const entry of value) {
    // A row with no category or no section is not a malformed row: it is an active job the classifier has not placed,
    // and public.job_function_facet_counts returns one for every such job (its GROUP BY groups the LEFT JOIN's nulls).
    // The route already discards exactly these - its map loop starts `if (!row.category || !row.section) continue` - so
    // skipping them here keeps one discard rule in one place and cannot change a count a reader sees. Rejecting the
    // whole payload instead is what stopped the first refresh run: 356 rows came back on 0a888121 and every one was
    // thrown away because a single unclassified job made the payload "unusable" (probe run 51283787735, job
    // 158417617748).
    if (!entry || typeof entry !== "object") return null;
    const category = typeof entry.category === "string" ? entry.category.trim() : "";
    const section = typeof entry.section === "string" ? entry.section.trim() : "";
    if (!category || !section) continue;
    const row = asCount(entry);
    // Everything else still rejects the payload: a count that is not a non-negative number, or a pill that is neither
    // null nor a string, is a malformation rather than an unclassified job.
    if (!row) return null;
    out.push(row);
  }
  // A payload that is empty AFTER the discard is still a miss: an empty snapshot would hide every option in the sheet.
  return out.length ? out : null;
}

export async function readFacetSnapshot(supabase: any): Promise<FacetSnapshot | null> {
  try {
    const { data, error } = await supabase.from(FACET_SNAPSHOT_TABLE).select("rows, computed_at").eq("id", 1).maybeSingle();
    if (error || !data) return null;
    const rows = usableSnapshotRows(data.rows);
    if (!rows) return null;
    const at = Date.parse(data.computed_at);
    return { rows, computedAt: Number.isFinite(at) ? at : 0 };
  } catch {
    return null;
  }
}

/** Never writes an empty snapshot or one over the size cap. Returns true when the row was written. */
export async function writeFacetSnapshot(supabase: any, payload: unknown): Promise<boolean> {
  try {
    const rows = usableSnapshotRows(payload);
    if (!rows) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(rows)).length; // UTF-8 bytes, what the table CHECK counts
    if (bytes > MAX_PAYLOAD_BYTES) return false;
    const { error } = await supabase.from(FACET_SNAPSHOT_TABLE).upsert(
      [{ id: 1, rows, row_count: rows.length, payload_bytes: bytes, computed_at: new Date().toISOString() }],
      { onConflict: "id" },
    );
    return !error;
  } catch {
    return false;
  }
}
