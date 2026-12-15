/**
 * The feed tail cursor, in one place because two callers need it: the browser feed (until it is retired) and the
 * route that serves the same tail server-side. A cursor is a plain delimited string rather than base64, and every
 * part is validated on the way back in before it reaches a PostgREST filter.
 */

export interface FeedTailCursor {
  at: string | null;
  id: string;
}

const FEED_TAIL_TAG = "t1";
const FEED_TAIL_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/;
const FEED_TAIL_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function encodeFeedTailCursor(c: FeedTailCursor): string {
  return [FEED_TAIL_TAG, c.at ?? "", c.id].join("|");
}

export function parseFeedTailCursor(raw?: string | null): FeedTailCursor | null {
  if (!raw || typeof raw !== "string") return null;
  // A cursor that travels through a URL or a query parser can arrive with the timestamp's "+" turned into a space.
  // Rejecting that read as "no cursor" and silently serving page one again is how a feed repeats itself, so the
  // space is put back before the timestamp is validated.
  const parts = raw.replace(/ (\d{2}:?\d{2})$/, "+$1").split("|");
  if (parts.length !== 3 || parts[0] !== FEED_TAIL_TAG) return null;
  const at = parts[1] ? parts[1] : null;
  if (at !== null && !FEED_TAIL_TS.test(at)) return null;
  if (!FEED_TAIL_ID.test(parts[2])) return null;
  return { at, id: parts[2] };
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
