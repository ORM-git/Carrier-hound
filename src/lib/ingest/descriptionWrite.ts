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
  return next.length >= current.length;
}

/** Ids whose stored body text must be read before deciding, in chunks small enough for the query string. */
export const STORED_BODY_READ_CHUNK = 100;
