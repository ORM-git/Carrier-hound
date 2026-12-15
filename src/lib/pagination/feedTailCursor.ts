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
  /**
   * The score of the last row served, when the walk is ordered by rung then score (owner, 15 Dec, via main). Rung-major
   * ordering means the position is `(rung, score, id)`, and the score cannot be recovered from a row that may have been
   * deleted between requests, so it rides in the cursor. It is carried inside the rung segment rather than as a sixth
   * field, so the cursor keeps five segments and the signature covers the same field count.
   */
  score?: number | null;
}

const FEED_TAIL_TAG = "t1";
const FEED_TAIL_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/;
const FEED_TAIL_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FEED_TAIL_RUNG = /^[a-z_]{3,24}$/;

/**
 * The reserved rung token that means "past the ladder" (owner, 15 Dec, via main).
 *
 * When every rung is dry below the anchor the feed must not end: the reader's filters have all given way, and the next
 * state is the tail - the newest rows below the anchor with every filter cleared. That state needs a cursor that names
 * it, and it cannot be a rung-less cursor: a rung-less cursor means "strict batch" and would restart the walk at the top
 * of the ladder, which is the repeat this route exists to remove. So one token is reserved for it. It is deliberately
 * not a name any declared rung can have (see LADDER_RUNGS), and an unknown token is not a state: the route treats a
 * cursor it cannot place as no cursor at all rather than guessing.
 */
export const FEED_TAIL_PAST_LADDER = "tail";

export function encodeFeedTailCursor(c: FeedTailCursor): string {
  const base = [FEED_TAIL_TAG, c.at ?? "", c.id];
  // A strict batch keeps the three-part shape it has always had, so nothing that reads a cursor today has to change.
  if (!c.rung) return base.join("|");
  // `rung` or `rung:score`. The score is the second half of the same segment, so a cursor written before this change -
  // a bare rung name - still parses, with no score, and the walk simply resumes at that rung's top.
  const segment = typeof c.score === "number" && Number.isFinite(c.score) ? `${c.rung}:${c.score}` : c.rung;
  return [...base, segment].join("|");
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
  const segment = parts.length >= 4 && parts[3] ? parts[3] : null;
  let rung: string | null = null;
  let score: number | null = null;
  if (segment !== null) {
    const colon = segment.lastIndexOf(":");
    const name = colon >= 0 ? segment.slice(0, colon) : segment;
    if (!FEED_TAIL_RUNG.test(name)) return null;
    rung = name;
    if (colon >= 0) {
      const raw = segment.slice(colon + 1);
      // A score is a finite number with at most four decimals. Anything else is a cursor we did not write.
      if (!/^\d{1,3}(\.\d{1,4})?$/.test(raw)) return null;
      score = Number(raw);
    }
  }
  return rung ? { at, id: parts[2], rung, ...(score === null ? {} : { score }) } : { at, id: parts[2] };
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
