/**
 * Whether an incoming description may replace the body already stored for a job.
 *
 * Owner, 16 Dec. The ingest update path wrote whatever the adapter sent over the stored body, and adapters do send
 * stubs: in one pass (16 Dec 02:15-02:19Z) 873 rows lost bodies of real length to 27-47 character summaries. Nothing
 * wrote their scoring_inputs - the value was already stored - so those rows simply stopped being derivable, and a
 * stored value with no body behind it is the shape that freezes a row at "no requirement stated".
 *
 * The rule is deliberately blunt: the incoming text replaces the stored one only when it is at least as long, so a
 * posting corrected downward keeps its fuller stored text. The feed can read a body longer than the live posting; it
 * cannot read a stub. Lengths are compared trimmed, because padding is not content.
 */
export function shouldReplaceStoredBody(
  stored: string | null | undefined,
  incoming: string | null | undefined
): boolean {
  const next = (incoming ?? "").trim();
  if (next.length === 0) return false;
  const current = (stored ?? "").trim();
  // An unchanged body is not a write. The ingest re-reads the stored body on every visit that touches a row, and
  // the length rule below answered "yes" for an identical body, so every one of those visits re-wrote the full text:
  // 48 GB of WAL in thirteen days (pg_stat_statements, statement 4630209700373934866) to store the bytes already
  // there. Comparing the text first costs a string compare and saves the whole write.
  if (next === current) return false;
  return next.length >= current.length;
}

/**
 * The most ids one `job_descriptions` read may carry (row 499, 29 Dec 2026).
 *
 * The read exists to compare a stored body before deciding to write, and its ids are already in hand - the visit
 * fetched them. Paging them at a fixed 100 meant a 400-row visit paid four round trips for a set it already held.
 * One read now covers a visit's ids up to this bound, and only an array larger than it is paged.
 *
 * The bound is the PostgREST `in` list, not a preference: 1,000 uuids is a ~37 KB query string, which is inside every
 * proxy limit this app sits behind and well under the point where the URL is the slow part. Raising it is a decision
 * that needs a measurement, not a nudge.
 */
export const STORED_BODY_READ_MAX_IDS = 1000;

/**
 * How the ids are split across reads: one group for anything up to the bound, and equal groups beyond it. Exported so
 * the count is asserted where it is decided, rather than inferred from how many rows came back - a row-count cell goes
 * green on the paging version it is meant to replace.
 */
export function chunkStoredBodyIds(ids: readonly string[]): string[][] {
  if (ids.length <= STORED_BODY_READ_MAX_IDS) return ids.length === 0 ? [] : [ids.slice()];
  const groups: string[][] = [];
  for (let i = 0; i < ids.length; i += STORED_BODY_READ_MAX_IDS) groups.push(ids.slice(i, i + STORED_BODY_READ_MAX_IDS));
  return groups;
}
