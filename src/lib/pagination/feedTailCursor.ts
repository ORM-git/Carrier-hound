/**
 * The feed tail cursor, in one place because two callers need it: the browser feed (until it is retired) and the
 * route that serves the same tail server-side. A cursor is a plain delimited string rather than base64, and every
 * part is validated on the way back in before it reaches a PostgREST filter.
 */

export interface FeedTailCursor {
  at: string | null;
  id: string;
  /**
   * The relaxation rung this batch is walking (owner, 15 Dec, via main: one filter at a time, in order, never mixing).
   * Null means the strict pool. It rides in the cursor because a rung is a property of the reader's session walk, not of
   * a request: without it every batch would restart the ladder at the top and a page could mix two rungs, which is the
   * behaviour this replaces. Absent in cursors written before this change, which parse as null (strict).
   */
  rung?: string | null;
}

const FEED_TAIL_TAG = "t1";
const FEED_TAIL_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/;
const FEED_TAIL_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FEED_TAIL_RUNG = /^[a-z_]{3,24}$/;

export function encodeFeedTailCursor(c: FeedTailCursor): string {
  const base = [FEED_TAIL_TAG, c.at ?? "", c.id];
  // A strict batch keeps the three-part shape it has always had, so nothing that reads a cursor today has to change.
  return c.rung ? [...base, c.rung].join("|") : base.join("|");
}

export function parseFeedTailCursor(raw?: string | null): FeedTailCursor | null {
  if (!raw || typeof raw !== "string") return null;
  // A cursor that travels through a URL or a query parser can arrive with the timestamp's "+" turned into a space.
  // Rejecting that read as "no cursor" and silently serving page one again is how a feed repeats itself, so the
  // space is put back before the timestamp is validated.
  const parts = raw.replace(/ (\d{2}:?\d{2})$/, "+$1").split("|");
  // 5 parts is a signed cursor: the signature is the last segment and is verified by readFeedTailCursor. Parsing stays
  // signature-agnostic so a caller can inspect a cursor it already holds; only the route decides to trust one.
  if ((parts.length !== 3 && parts.length !== 4 && parts.length !== 5) || parts[0] !== FEED_TAIL_TAG) return null;
  const at = parts[1] ? parts[1] : null;
  if (at !== null && !FEED_TAIL_TS.test(at)) return null;
  if (!FEED_TAIL_ID.test(parts[2])) return null;
  // A rung name is a rung name or nothing: anything else is a cursor we did not write.
  // A signed cursor always carries the rung segment, empty when the batch is strict, so 5 parts is unambiguous.
  const rung = parts.length >= 4 && parts[3] ? parts[3] : null;
  if (rung !== null && !FEED_TAIL_RUNG.test(rung)) return null;
  return rung ? { at, id: parts[2], rung } : { at, id: parts[2] };
}

/**
 * Does a page that was given `from` and hands back `to` actually move forward?
 *
 * A keyset walk goes strictly downward: older posted_at first, and within one timestamp a smaller id. A cursor that is
 * not strictly below the one the request arrived with is the same window again, and handing it back is how a feed
 * repeats itself forever (owner, 15 Dec, measured live on an exhausted filter set: pages two to four served 0 new rows
 * while hasNextPage stayed true and the cursors alternated). A null `at` is the null-posted segment, which walks by id.
 */
export function cursorAdvances(from: FeedTailCursor, to: FeedTailCursor): boolean {
  if (to.at === null) return from.at !== null || String(to.id) < String(from.id);
  if (from.at === null) return false;
  if (to.at < from.at) return true;
  if (to.at > from.at) return false;
  return String(to.id) < String(from.id);
}
