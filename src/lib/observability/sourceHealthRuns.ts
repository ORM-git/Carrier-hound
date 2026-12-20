/** Reading the runs a source-health verdict is allowed to rest on.
 *
 * The freshness check answers "when did each expected source last succeed?" over a seven-day window, so the read has
 * to be the whole window. It used to be the newest 50 rows: on 20 Dec, at the reference times of the two red runs,
 * the window held 153 and 159 rows and the newest 50 reached back only to 12-18 09:52 / 12-18 18:51 - about 2.3 days.
 * A source whose last write sat at rank 62 or 71 (rss-weworkremotely, 12-17 23:42) was outside that sample, so the
 * gate called it "never seen" while its own threshold was 48 hours. The check was measuring the sample, not the rule.
 *
 * So: no cap on the window, only on a single request. The read pages by `finished_at` keyset (stable while rows are
 * being inserted, unlike an offset) until a page comes back short, and the page cap below is a runaway guard on a
 * pathological window rather than a limit on how far back the verdict may look - twenty pages of a thousand is ~26
 * days of runs at the busiest rate this table has ever recorded.
 */
import type { IngestRunSnapshot } from "./sourceHealth";

export const SOURCE_HEALTH_RUNS_PAGE = 1000;
export const SOURCE_HEALTH_RUNS_MAX_PAGES = 20;

/** The slice of the Supabase client this module uses, so a test can supply its own. */
export interface IngestRunsReadClient {
  from(table: string): any;
}

export interface FetchIngestRunsOptions {
  pageSize?: number;
  maxPages?: number;
}

/** Every run in the window, newest first. Throws on a read error so the gate reports unavailable, not healthy. */
export async function fetchIngestRunsInWindow(
  client: IngestRunsReadClient,
  sinceIso: string,
  options: FetchIngestRunsOptions = {}
): Promise<IngestRunSnapshot[]> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? SOURCE_HEALTH_RUNS_PAGE));
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? SOURCE_HEALTH_RUNS_MAX_PAGES));
  const rows: IngestRunSnapshot[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    let query = client
      .from("ingest_runs")
      .select("started_at,finished_at,status,per_source_counts")
      .gte("finished_at", sinceIso)
      .order("finished_at", { ascending: false })
      .limit(pageSize);
    if (cursor) query = query.lt("finished_at", cursor);

    const { data, error } = await query;
    if (error) throw new Error(`ingest_runs query failed: ${error.message}`);
    const batch: IngestRunSnapshot[] = Array.isArray(data) ? data : [];
    rows.push(...batch);
    if (batch.length < pageSize) return rows;

    const next = batch[batch.length - 1]?.finished_at ?? null;
    if (!next || next === cursor) return rows; // no progress: stop rather than read the same page forever
    cursor = next;
  }

  return rows;
}
