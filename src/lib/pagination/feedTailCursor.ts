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

/**
 * The cursor is signed (owner, 15 Dec, via main).
 *
 * The keeper forged one by hand: take a server-minted strict cursor, edit its last field, and the feed served
 * other_countries rows immediately. The jobs are public, so nothing leaked - but the ladder exists to control how far the
 * feed widens and how fast, and a cursor anyone can edit controls nothing. So the rung (and the rest of the position) is
 * signed with HMAC-SHA256 over `at|id|rung`, keyed from a server secret the browser never sees.
 *
 * Two rules that matter more than the cryptography:
 * - A cursor with no signature - one minted before this change, still sitting in a reader's tab - verifies as false and
 *   is treated exactly like no cursor: the strict batch. It never errors and it never 500s a feed.
 * - Every failure (forged rung, edited anchor, truncated signature, no signature) is the same answer: null. Nothing in
 *   the response tells a caller which part failed, because that is a gift to whoever is probing it.
 *
 * Web Crypto, not node:crypto: this route runs on the edge (runtime = "edge"), where node:crypto is not available. That
 * makes signing and verification async, which is why the route awaits them at its mint and parse sites.
 */
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";

const FEED_CURSOR_KEY_LABEL = "cm-feed-tail-cursor-v1";
const encoder = new TextEncoder();

/**
 * The signing secret: an existing server secret, never sent to the browser. Read through getRuntimeEnv so a Cloudflare
 * binding and process.env resolve the same way they do everywhere else in this codebase.
 */
export function feedCursorSecret(cfEnv?: Record<string, any>): string | null {
  const read = (k: string): string | null => {
    const v = getRuntimeEnv(k, cfEnv);
    return typeof v === "string" && v.trim() ? v : null;
  };
  return read("SUPABASE_SERVICE_ROLE_KEY") || read("SUPABASE_SERVICE_KEY") || null;
}

async function cursorKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${FEED_CURSOR_KEY_LABEL}:${secret}`));
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signatureFor(body: string, secret: string): Promise<string> {
  const key = await cursorKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  // 16 bytes is plenty for a cursor and keeps the query string short.
  return toBase64Url(new Uint8Array(signature).slice(0, 16));
}

/** Length-independent comparison, so a forged signature cannot be found byte by byte. */
function signaturesMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Mints a signed cursor. With no secret configured the cursor is minted unsigned, which reads back as "no cursor". */
export async function signFeedTailCursor(c: FeedTailCursor, secret: string | null): Promise<string> {
  // Always four segments before the signature, with an empty rung for a strict batch: a signed strict cursor and an
  // unsigned rung cursor would otherwise both be four parts and could not be told apart.
  const body = [FEED_TAIL_TAG, c.at ?? "", c.id, c.rung ?? ""].join("|");
  if (!secret) return body;
  return `${body}|${await signatureFor(body, secret)}`;
}

/**
 * Parses a cursor only if it is signed with this secret. Null for anything else - unsigned, forged, edited, truncated -
 * and the caller treats null as "no cursor", which is the strict batch.
 */
export async function readFeedTailCursor(raw: string | null | undefined, secret: string | null): Promise<FeedTailCursor | null> {
  const parsed = parseFeedTailCursor(raw);
  if (!parsed) return null;
  // No secret configured (a dev box, a test without one): nothing can be verified, so nothing is trusted either.
  if (!secret) return null;
  const parts = String(raw).split("|");
  if (parts.length !== 5) return null;
  const body = parts.slice(0, 4).join("|");
  const expected = await signatureFor(body, secret);
  if (!signaturesMatch(parts[4], expected)) return null;
  return parsed;
}
