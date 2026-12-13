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
  const parts = raw.split("|");
  if (parts.length !== 3 || parts[0] !== FEED_TAIL_TAG) return null;
  const at = parts[1] ? parts[1] : null;
  if (at !== null && !FEED_TAIL_TS.test(at)) return null;
  if (!FEED_TAIL_ID.test(parts[2])) return null;
  return { at, id: parts[2] };
}
