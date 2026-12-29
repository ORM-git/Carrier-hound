/**
 * The feed tail cursor, in one place because two callers need it: the browser feed (until it is retired) and the
 * route that serves the same tail server-side. A cursor is a plain delimited string rather than base64, and every
 * part is validated on the way back in before it reaches a PostgREST filter.
 */

/** Where a rung's own walk stands: the last row THAT RUNG served. */
export interface RungAnchor {
  at: string | null;
  id: string;
}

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
   * The rung's own position (owner, 16 Dec, via main). The strict walk's anchor is the reader's place in the reader's
   * own filters; a rung is a different list - its rows are the ones that match the relaxed filter and do NOT match the
   * strict one - so it needs a position of its own. Reading a rung below the reader's anchor made every rung read dry
   * once the walk was deep (the anchor sits at the oldest edge of the corpus), which is how a feed with 1,935 matched
   * rows ended at 1,590 with three rungs that had never fired.
   *
   * Absent means "this rung starts at its top". It rides inside the rung segment, after a "~", so the field count and
   * the signature body are unchanged and every cursor already in flight still parses and verifies.
   */
  rungAnchor?: RungAnchor | null;
  /**
   * Rows already served that a later rung can meet again, as short names. It says what not to serve, never where to
   * resume: `at` and `id` stay the position. Only a signed cursor carries it, and only when there is such a row.
   */
  served?: string[];
  /**
   * Strict rows the per-company limit kept off the pages above `at`/`id`, as the same short names (row 271). They are
   * served when nothing strict is left below the anchor. Only a signed cursor carries it.
   */
  held?: string[];
}

const FEED_TAIL_TAG = "t1";
const FEED_TAIL_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/;
const FEED_TAIL_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const FEED_TAIL_RUNG = /^[a-z_]{3,24}$/;
/**
 * How many served names a cursor may carry (29 Dec 2026: 100 -> 400).
 *
 * The names are what stops a later read serving a row an earlier page already showed. A 25-page walk at pageSize 25
 * serves about 600 rows, and the repeats a live signed-in walk measured were up to fourteen pages apart - so a hundred
 * names covered only the first four pages and the rest repeated. 400 covers a 16-page walk at 25 rows a page, which is
 * deeper than a reader scrolls; past it the oldest names fall out and a repeat becomes possible again, which is the
 * behaviour every page had before this. A cursor that cannot carry the names never becomes an error: an absent or
 * shorter set simply excludes less.
 */
export const FEED_TAIL_SERVED_MAX = 400;
/**
 * 600 held names, 4,800 characters. When the list is full, a page ends before the next row that it would have to name.
 *
 * The ceiling is measured, not picked (30 Dec 2026). Against the deployed feed, a request with a deliberately long query
 * string was accepted at 64,000 bytes and refused at 66,000 with "Header overflow", so the deployment's limit sits
 * between the two. 700 names in total is 5,600 characters plus the position and the signature - under a tenth of that
 * limit, with room for every other parameter the feed sends.
 *
 * It was 200 because the repeats measured 73 to 207 rows behind their first service, and a set covering four pages of
 * 25 would not reach the far end of that. 600 covers roughly twenty-four pages, which is past the measured depth with
 * headroom.
 */
export const FEED_TAIL_HELD_MAX = 600;
/**
 * How many raw rows one recovery read below the pool asks for (30 Dec 2026).
 *
 * Deliberately not FEED_TAIL_HELD_MAX, and it was that by accident for one commit. The cap is how many names a cursor
 * can carry; this is how far one read reaches, and tying them meant raising the cap tripled every recovery read on the
 * request path without widening the reach the recovery was written against. Three rounds of 200 reach 600 raw rows
 * below the pool's oldest row, which is the reach its comment claims.
 */
export const FEED_TAIL_BELOW_READ_ROWS = 200;
const FEED_TAIL_NAMES = new RegExp(`^((?:[0-9a-f]{8}){0,${FEED_TAIL_SERVED_MAX}})(?:-((?:[0-9a-f]{8}){1,${FEED_TAIL_HELD_MAX}}))?$`);
/** The names segment: `served`, then `-held` when there is any. Empty when there is neither. */
export const namesSegment = (c: FeedTailCursor): string =>
  (c.served ?? []).join("") + (c.held?.length ? `-${c.held.join("")}` : "");
/** The rung segment's own separator: `category~<ts>~<uuid>`. It cannot collide with "|", so the field count holds. */
const RUNG_ANCHOR_SEP = "~";

/**
 * The fourth segment: the rung's name, and the rung's own anchor when it has one.
 *
 * A rung with no anchor writes just its name, which is what every cursor written before this change carries - so an
 * old cursor resumes as "start this rung at its top", the only reading that cannot repeat a row.
 */
export function rungSegment(c: FeedTailCursor): string {
  if (!c.rung) return "";
  const a = c.rungAnchor;
  return a ? [c.rung, a.at ?? "", a.id].join(RUNG_ANCHOR_SEP) : c.rung;
}

export function encodeFeedTailCursor(c: FeedTailCursor): string {
  const base = [FEED_TAIL_TAG, c.at ?? "", c.id];
  // A strict batch keeps the three-part shape it has always had, so nothing that reads a cursor today has to change.
  return c.rung ? [...base, rungSegment(c)].join("|") : base.join("|");
}

export function parseFeedTailCursor(raw?: string | null): FeedTailCursor | null {
  if (!raw || typeof raw !== "string") return null;
  // 6 parts is a signed cursor that also names rows: read the other five as always.
  const six = raw.split("|");
  if (six.length === 6) {
    const [names] = six.splice(4, 1);
    const [, served, held] = (names && FEED_TAIL_NAMES.exec(names)) || [];
    const rest = served === undefined ? null : parseFeedTailCursor(six.join("|"));
    return rest && { ...rest, ...(served ? { served: served.match(/.{8}/g)! } : {}), ...(held ? { held: held.match(/.{8}/g)! } : {}) };
  }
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
  const segment = parts.length >= 4 ? parts[3] : "";
  if (!segment) return { at, id: parts[2] };
  const pieces = segment.split(RUNG_ANCHOR_SEP);
  // One piece is a rung and nothing else; three is a rung with its own anchor. Two is a half-written anchor, and a
  // cursor we did not write is not a position we guess at: it reads as no cursor, which is the strict first page.
  if (pieces.length !== 1 && pieces.length !== 3) return null;
  // Same repair the reader's own timestamp gets: a query parser turns "+05:30" into " 05:30", and reading that as a
  // forged cursor would send a deep walk back to page one.
  const [rung, rawAnchorAt, anchorId] = pieces;
  const anchorAt = rawAnchorAt ? rawAnchorAt.replace(/ (\d{2}:?\d{2})$/, "+$1") : rawAnchorAt;
  if (!FEED_TAIL_RUNG.test(rung)) return null;
  if (pieces.length === 1) return { at, id: parts[2], rung };
  // An anchor with no rung is not a thing this route mints, and an anchor id that is not a row id is a forgery.
  if (anchorAt && !FEED_TAIL_TS.test(anchorAt)) return null;
  if (!FEED_TAIL_ID.test(anchorId)) return null;
  return { at, id: parts[2], rung, rungAnchor: { at: anchorAt ? anchorAt : null, id: anchorId } };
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

/**
 * The lowest position a served page actually holds, under the cursor's own ordering (26 Dec 2026).
 *
 * The walk's next anchor is "where this page got to", and the page's LAST element is not it whenever the rows were
 * re-ordered for display. Measured live on the feed: page 5 arrived with the anchor `at: null, id: 19817f7f`, served
 * `0b2c7f73` (below the anchor) and `d0511d3f` (above it), printed them in score order, and the guard read the last
 * element - `"d0" < "19"` is false - called the page stuck, and ended the list with twenty-four rows still in the
 * corpus. The same cursor at pageSize 50 served 35 rows before that judgement, which is what a page-size-dependent
 * end looks like.
 *
 * So the anchor is the minimum under the order the cursor reads back in: posted_at DESC NULLS LAST, then id DESC.
 * The null-posted segment sorts last, so any undated row on the page is the lowest position; among them the smallest
 * id. With no undated row it is the oldest posted_at, and the smallest id within it. This is deliberately the same
 * comparison `cursorAdvances` makes, so the position this returns is one the next request can advance from.
 */
export function lowestServedAnchor(rows: Array<{ id: unknown; posted_at?: string | null } | null | undefined> | null | undefined): { at: string | null; id: string } | null {
  let best: { at: string | null; id: string } | null = null;
  for (const row of rows ?? []) {
    if (!row || row.id === null || row.id === undefined) continue;
    const at = (row as { posted_at?: string | null }).posted_at ?? null;
    const id = String(row.id);
    if (!best) { best = { at, id }; continue; }
    // Undated rows come after every dated row, so an undated row always wins the position.
    if (best.at !== null && at === null) { best = { at, id }; continue; }
    if (best.at === null && at !== null) continue;
    if (at !== null && best.at !== null && at < best.at) { best = { at, id }; continue; }
    if (at === best.at && id < best.id) best = { at, id };
  }
  return best;
}

/**
 * Does a rung's own walk move forward?
 *
 * The same rule as cursorAdvances, applied to the rung's anchor instead of the reader's: a rung is read newest-first
 * within its own rows, so the next anchor has to be strictly below the one the request arrived with. `from` null is
 * the top of the rung, and any row served from there is an advance. `to` null is a rung that finished - not an advance
 * within itself, and the caller only asks when the same rung continues.
 */
export function rungAnchorAdvances(from: RungAnchor | null | undefined, to: RungAnchor | null | undefined): boolean {
  if (!to) return false;
  if (!from) return true;
  if (to.at === null) return from.at !== null || String(to.id) < String(from.id);
  if (from.at === null) return false;
  if (to.at < from.at) return true;
  if (to.at > from.at) return false;
  return String(to.id) < String(from.id);
}
