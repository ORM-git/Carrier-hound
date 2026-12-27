/** Reading the runs a source-health verdict is allowed to rest on.
 *
 * The freshness check answers "when did each expected source last succeed?" over a seven-day window, so the read has
 * to be the whole window. It used to be the newest 50 rows: on 20 Dec, at the reference times of the two red runs,
 * the window held 153 and 159 rows and the newest 50 reached back only to 12-18 09:52 / 12-18 18:51 - about 2.3 days.
 * A source whose last write sat at rank 62 or 71 (rss-weworkremotely, 12-17 23:42) was outside that sample, so the
 * gate called it "never seen" while its own threshold was 48 hours. The check was measuring the sample, not the rule.
 *
 * So the read pages the window instead of sampling it, and it FAILS CLOSED. A partial window is not a verdict: if the
 * page cap is reached, or a page brings nothing new so the cursor cannot advance, this throws and the gate reports
 * unavailable. Returning what it happened to read would be the original bug with a larger number in it.
 *
 * Pages are ordered by `finished_at` then `id`, and the cursor is that pair (`finished_at < ts` OR `finished_at = ts AND
 * id < cursor id`). `finished_at` alone is not unique - no tracked migration constrains it - so a cursor on it alone
 * would skip every row that ties the boundary timestamp, and those are exactly the rows a busy window has.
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

const rowKey = (row: IngestRunSnapshot, index: number): string => {
  const id = (row as { id?: unknown }).id;
  return typeof id === "string" && id ? `id:${id}` : `row:${row.finished_at ?? "null"}:${index}`;
};

/** Every run in the window, newest first. Throws when the window cannot be read in full. */
export async function fetchIngestRunsInWindow(
  client: IngestRunsReadClient,
  sinceIso: string,
  options: FetchIngestRunsOptions = {}
): Promise<IngestRunSnapshot[]> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? SOURCE_HEALTH_RUNS_PAGE));
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? SOURCE_HEALTH_RUNS_MAX_PAGES));
  const rows: IngestRunSnapshot[] = [];
  const seen = new Set<string>();
  let cursor: { finishedAt: string; id: string } | null = null;

  for (let page = 0; page < maxPages; page++) {
    let query = client
      .from("ingest_runs")
      // `blocked_boards` is read beside the JSONB so the gate can use the column migration 20261221a added. The
      // JSONB stays in the select: rows written before the migration have no column, and the fallback needs it.
      .select("id,started_at,finished_at,status,per_source_counts,blocked_boards,error")
      .gte("finished_at", sinceIso)
      .order("finished_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(pageSize);
    // Keyset on the pair, not on finished_at alone: no tracked migration makes finished_at unique, so a strict `<`
    // would skip every row that ties the boundary timestamp - and a busy window is exactly where ties are.
    if (cursor) {
      const ts = `"${cursor.finishedAt}"`;
      query = query.or(`finished_at.lt.${ts},and(finished_at.eq.${ts},id.lt."${cursor.id}")`);
    }

    const { data, error } = await query;
    if (error) throw new Error(`ingest_runs query failed: ${error.message}`);
    const batch: IngestRunSnapshot[] = Array.isArray(data) ? data : [];

    let added = 0;
    batch.forEach((row, index) => {
      const key = rowKey(row, index);
      if (seen.has(key)) return;
      seen.add(key);
      rows.push(row);
      added += 1;
    });

    if (batch.length < pageSize) return rows; // short page: the window is exhausted
    if (added === 0) {
      throw new Error(
        `ingest_runs window read made no progress after ${cursor?.finishedAt ?? "the first page"}: a full page brought no ` +
          `row the cursor had not already passed. Refusing to judge a partial window.`
      );
    }
    const last = batch[batch.length - 1] as { finished_at?: string | null; id?: string | null };
    const finishedAt = typeof last?.finished_at === "string" ? last.finished_at : null;
    const id = typeof last?.id === "string" ? last.id : null;
    if (!finishedAt || !id) {
      throw new Error(
        "ingest_runs window read reached a full page with no (finished_at, id) to page from; refusing a partial window."
      );
    }
    cursor = { finishedAt, id };
  }

  throw new Error(
    `ingest_runs window read hit its page cap (${maxPages} pages of ${pageSize}) before the window was exhausted. ` +
      `Refusing to judge a partial window.`
  );
}
