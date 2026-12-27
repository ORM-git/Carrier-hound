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

/** The live jobs that the snapshot leaves out: a job with no category is in no job-function filter, and one with no section is in no section or pill. */
export function unplacedJobCounts(value: unknown): { total: number; noCategory: number; noSection: number } {
  const out = { total: 0, noCategory: 0, noSection: 0 };
  for (const row of Array.isArray(value) ? value : []) {
    const jobs = Number(row?.jobs) || 0;
    out.total += jobs;
    if (!row?.category) out.noCategory += jobs;
    else if (!row.section) out.noSection += jobs;
  }
  return out;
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
/**
 * How much of the previous row's row count a new write must keep (23 Dec).
 *
 * A well-formed payload that has quietly lost rows is the failure nobody notices: every row validates, the write
 * succeeds, the sheet stays fast and complete-looking, and sections disappear until the next refresh. So a write that
 * shrinks the row count below this fraction of the row it would replace is REFUSED - and refused loudly, by returning
 * false so the refresh job exits 1, because a silent refusal leaves the old row in place and reads exactly like a
 * successful run.
 *
 * Two cases this deliberately does not cover, stated rather than implied:
 * - The FIRST write has no previous row to compare against, so the guard does not apply. "No previous row" is not
 *   "below the threshold" and must never be read as a refusal.
 * - Real shrinkage (a big expiry sweep, a vocabulary change) is NOT distinguished from a bad payload. When the corpus
 *   genuinely shrinks, set FACET_SNAPSHOT_MIN_ROW_RATIO lower for that run (0 accepts any non-empty payload) rather
 *   than deleting the guard: the guard is what makes a silent partial write impossible, and a guard that can be removed
 *   in a hurry is one that gets removed in a hurry.
 */
const DEFAULT_MIN_ROW_RATIO = 0.8;

function minRowRatio(): number {
  const raw = Number(process.env.FACET_SNAPSHOT_MIN_ROW_RATIO);
  if (!Number.isFinite(raw) || raw < 0) return DEFAULT_MIN_ROW_RATIO;
  return raw > 1 ? 1 : raw;
}

/** The row count currently stored, or null when there is no row (or it cannot be read). */
async function previousRowCount(supabase: any): Promise<number | null> {
  try {
    const { data, error } = await supabase.from(FACET_SNAPSHOT_TABLE).select("row_count").eq("id", 1).maybeSingle();
    if (error || !data) return null;
    const count = Number(data.row_count);
    return Number.isFinite(count) && count > 0 ? count : null;
  } catch {
    return null;
  }
}

export async function writeFacetSnapshot(supabase: any, payload: unknown): Promise<boolean> {
  try {
    const rows = usableSnapshotRows(payload);
    if (!rows) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(rows)).length; // UTF-8 bytes, what the table CHECK counts
    if (bytes > MAX_PAYLOAD_BYTES) return false;
    // The shrink guard (23 Dec). Compared against the row this write would replace, never against a constant: the
    // vocabulary grows and shrinks legitimately, and a fixed floor would either refuse real growth or accept real loss.
    const previous = await previousRowCount(supabase);
    const ratio = minRowRatio();
    // A deliberate bypass must leave a trace (23 Dec). The override exists because real shrinkage is real, but a guard
    // that can be switched off silently is a guard nobody can trust: this line names the ratio in use, the count it
    // replaced and the count it let through, in the run's own output rather than in a comment.
    if (process.env.FACET_SNAPSHOT_MIN_ROW_RATIO !== undefined && process.env.FACET_SNAPSHOT_MIN_ROW_RATIO !== "") {
      console.log(
        `job-function facet snapshot: shrink guard OVERRIDDEN for this run - ratio=${ratio}, stored=${previous ?? "none"}, incoming=${rows.length}`,
      );
    }
    if (previous !== null && rows.length < previous * ratio) {
      console.error(
        `job-function facet snapshot refused: ${rows.length} rows is below ${Math.round(ratio * 100)}% of the stored ${previous}` +
          ` (set FACET_SNAPSHOT_MIN_ROW_RATIO to accept a real shrink)`,
      );
      return false;
    }
    const { error } = await supabase.from(FACET_SNAPSHOT_TABLE).upsert(
      [{ id: 1, rows, row_count: rows.length, payload_bytes: bytes, computed_at: new Date().toISOString() }],
      { onConflict: "id" },
    );
    return !error;
  } catch {
    return false;
  }
}

/**
 * Whether the snapshot is worth rebuilding (26 Dec 2026).
 *
 * The row had no age bound at all. Measured live on build 9b4f5c9af45c: the route was serving a snapshot **108-109
 * minutes old**, written by a workflow that fires only on `workflow_run` for the ingest pipelines and has no cron. So
 * the sheet's counts lagged the corpus by however long it had been since an ingest finished, and an ingest that stopped
 * would leave the sheet serving hours-old counts while every other surface looked healthy.
 *
 * Two reasons to refresh, and a skip needs both to be false:
 *   - `data-moved`: the newest completed ingest finished after the snapshot was computed. Every count in the row comes
 *     from rows an ingest wrote, so this is the only thing that can change the numbers.
 *   - `over-age`: the row is older than FACET_SNAPSHOT_FRESH_MS. The corpus can move without an ingest (cleanup, the
 *     expiry gate, a manual write), so age is its own reason rather than a fallback.
 *
 * Everything that cannot PROVE the row is current refreshes: no row, an unparsable `computed_at`, and - deliberately -
 * a snapshot whose age cannot be established. The cost of a needless rebuild is one 6.9s GROUP BY in CI; the cost of a
 * wrong skip is a sheet whose counts stop moving.
 */
export function facetSnapshotRefreshNeeded(args: {
  hasSnapshot: boolean;
  computedAt?: string | null;
  newestIngestFinishedAt?: string | null;
  now?: number;
}): { refresh: boolean; reason: "no-snapshot" | "unreadable-computed-at" | "data-moved" | "over-age" | "fresh" } {
  if (!args.hasSnapshot) return { refresh: true, reason: "no-snapshot" };
  const now = typeof args.now === "number" && Number.isFinite(args.now) ? args.now : Date.now();
  const computedAt = Date.parse(String(args.computedAt ?? ""));
  if (!Number.isFinite(computedAt)) return { refresh: true, reason: "unreadable-computed-at" };
  const ingestAt = Date.parse(String(args.newestIngestFinishedAt ?? ""));
  if (Number.isFinite(ingestAt) && ingestAt > computedAt) return { refresh: true, reason: "data-moved" };
  if (now - computedAt > FACET_SNAPSHOT_FRESH_MS) return { refresh: true, reason: "over-age" };
  return { refresh: false, reason: "fresh" };
}

/**
 * The row's `computed_at`, or null when there is no usable row. One small read, never the payload.
 *
 * A read that fails is a null here rather than a throw: the caller treats null as "no snapshot" and refreshes, which is
 * the safe direction for a cache that must not freeze.
 */
export async function readFacetSnapshotMeta(supabase: any): Promise<{ computedAt: string | null } | null> {
  try {
    const { data, error } = await supabase
      .from(FACET_SNAPSHOT_TABLE)
      .select("computed_at")
      .eq("id", 1)
      .maybeSingle();
    if (error || !data) return null;
    const computedAt = typeof data.computed_at === "string" ? data.computed_at : null;
    return { computedAt };
  } catch {
    return null;
  }
}
