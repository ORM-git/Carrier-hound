/**
 * The ranked feed cursor: a position in the reader's RANKED POOL, not in the corpus.
 *
 * Why it exists (owner, 22 Dec, via main): page 1 of /api/jobs/recommended is score-descending, but a cursor page came
 * back in recency order with scores attached - page 2 read 55,55,35,35,55,35 and page 3 had 68s mid-page. The browser
 * re-sorts with compareByRecommendedRanking, so the pixels looked right while the server's contract was wrong: any client
 * that is not our own UI got unranked pages with no way to tell. A cursor page is now the next window of the same ranked
 * list page 1 came from, which is also the cheaper answer - a ranked slice out of the cached pool measured 775ms of app
 * time against the keyset tail read's 1,347ms on the same build.
 *
 * The pool version is part of the position, not a follow-up (owner, 22 Dec, via main). The ranked order is a function of
 * the 500-row pool, and that pool is cached for five minutes: a cursor minted before the entry expired and spent after it
 * would index into a different list, and a row that repeats or a gap that opens at a page boundary is exactly the quiet
 * wrongness a reader notices and cannot report. So the cursor carries a fingerprint of the pool it was minted against,
 * and a walk whose pool no longer matches is handed to the tail - the recency walk - which says so in the body.
 *
 * The plain encode/parse helpers live here and hold no secret, so this file is safe to import from the browser side of
 * the build; signing stays in feedTailCursorSigning.ts (server only), the same split the tail cursor already uses.
 */
import { fnv1aHex } from "@/lib/matcher/scoring";

export interface RankedFeedCursor {
  /** How many rows of the ranked pool the reader has already been served. */
  off: number;
  /** The pool this position belongs to: 8 hex characters over the pool's row ids, in pool order. */
  pool: string;
  /**
   * The anchor of the last row served, carried so a walk that runs out of ranked pool can hand over to the tail without
   * re-reading the pool to find where it stopped. Null when that row had no posted_at.
   */
  at: string | null;
  id: string;
}

const RANKED_TAG = "r1";
const POOL_PRINT = /^[0-9a-f]{8}$/;
const FEED_TAIL_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}:?\d{2}|Z)?$/;
const FEED_TAIL_ID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** A pool is at most 500 rows today; the bound is here so an edited offset cannot ask for an absurd window. */
const MAX_OFFSET = 100000;

/**
 * A fingerprint of the pool a page was served from.
 *
 * Order-sensitive on purpose: the pool arrives in the read's own order (posted_at desc), and a re-ordered or re-read pool
 * is a different list even when it holds the same rows, which is precisely when a stored offset stops meaning anything.
 * Cheap enough to compute per request - one pass over 500 ids.
 */
export function poolFingerprint(rows: Array<{ id?: unknown }> | null | undefined): string {
  const list = rows || [];
  const ids = list.map((row) => String(row?.id ?? "")).join(",");
  return fnv1aHex(`${list.length}:${ids}`).padStart(8, "0");
}

export function encodeRankedFeedCursor(c: RankedFeedCursor): string {
  return [RANKED_TAG, String(c.off), c.pool, c.at ?? "", c.id].join("|");
}

export function parseRankedFeedCursor(raw?: string | null): RankedFeedCursor | null {
  if (!raw || typeof raw !== "string") return null;
  const parts = raw.split("|");
  // Five parts is an unsigned cursor; six is a signed one. Parsing stays signature-agnostic, exactly as the tail cursor's
  // does, so a caller can inspect a cursor it already holds - only the route decides to trust one.
  if ((parts.length !== 5 && parts.length !== 6) || parts[0] !== RANKED_TAG) return null;
  // `String(off) !== parts[1]` rejects "07", "+7" and " 7": a position is a position, and a cursor we did not write is not
  // one we guess at.
  const off = Number.parseInt(parts[1], 10);
  if (!Number.isFinite(off) || off < 0 || off > MAX_OFFSET || String(off) !== parts[1]) return null;
  if (!POOL_PRINT.test(parts[2])) return null;
  // A cursor that travelled through a query parser can arrive with the timestamp's "+" turned into a space.
  const at = parts[3] ? parts[3].replace(/ (\d{2}:?\d{2})$/, "+$1") : null;
  if (at !== null && !FEED_TAIL_TS.test(at)) return null;
  if (!FEED_TAIL_ID.test(parts[4])) return null;
  return { off, pool: parts[2], at, id: parts[4] };
}
