/**
 * Cursor signing and verification - SERVER ONLY (owner, 15 Dec, via main).
 *
 * Nothing in the browser bundle may import this file: it reads a server secret and uses Web Crypto to sign. The browser
 * treats every cursor as an opaque string it was handed and passes it back unchanged; it never mints or verifies one. The
 * plain encode/parse helpers stay in feedTailCursor.ts, which is client-safe and holds no secret.
 */
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { FEED_TAIL_SERVED_MAX, namesSegment, parseFeedTailCursor, rungSegment, type FeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { encodeRankedFeedCursor, parseRankedFeedCursor, poolFingerprint, type RankedFeedCursor } from "@/lib/pagination/rankedFeedCursor";

const FEED_TAIL_TAG = "t1";

/** One row's name in `served`: 8 hex characters over the whole id. */
export const servedKey = (id: unknown): string => poolFingerprint([{ id }]);
/** The names a page hands on: the ones it was given, then its own, capped to the NEWEST. The last names win: a re-serve repeats the rows nearest the hand-off, not the ones at the top of the rung. */
export const servedNames = (before: string[] | undefined, rows: Array<{ id?: unknown }>): string[] =>
  // The NEWEST names, not the oldest (29 Dec 2026). The rows at risk of being served twice are the ones nearest the
  // hand-off, and a walk that keeps its oldest 400 hands over pages 1-16 while evicting the pages immediately before it -
  // measured on a 25-page walk, that is exactly where the last repeats came from. `slice(-MAX)` looks arbitrary; it is
  // not, and turning it back into `slice(0, MAX)` re-serves the hand-off page.
  [...new Set([...(before ?? []), ...rows.map((r) => servedKey(r.id))])].slice(-FEED_TAIL_SERVED_MAX);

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

/**
 * Mints a cursor for /api/jobs/recommended. EVERY cursor the route issues is signed, strict ones included (owner, 15 Dec,
 * via main): `t1|at|id|rung|signature`, with the rung segment empty for a strict batch. With no secret configured the
 * cursor is minted unsigned, which reads back as "no cursor".
 */
export async function signFeedTailCursor(c: FeedTailCursor, secret: string | null): Promise<string> {
  // Always four segments before the signature, with an empty rung for a strict batch: a signed strict cursor and an
  // unsigned rung cursor would otherwise both be four parts and could not be told apart.
  // The rung segment carries the rung's own anchor after a "~" (owner, 16 Dec, via main), so the body still has four
  // fields and the signature still covers every part of the position - the rung's anchor included.
  const body = [FEED_TAIL_TAG, c.at ?? "", c.id, rungSegment(c), ...(namesSegment(c) ? [namesSegment(c)] : [])].join("|");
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
  // Every cursor this route accepts carries a valid signature, or it is no cursor at all: unsigned legacy cursors, edited
  // anchors, edited rungs and truncated signatures all read the same way and the caller answers the strict first page.
  if (!secret) return null;
  const parts = String(raw).split("|");
  if (parts.length !== 5 && parts.length !== 6) return null;
  const body = parts.slice(0, -1).join("|");
  const expected = await signatureFor(body, secret);
  if (!signaturesMatch(parts[parts.length - 1], expected)) return null;
  return parsed;
}

/**
 * The ranked walk's cursor, signed with the same key and the same rules as the tail cursor (22 Dec).
 *
 * `r1|offset|pool|at|id|signature`. Every part of the position is covered, the pool fingerprint included - a caller who
 * edits the offset to jump into another reader's window, or edits the fingerprint to keep a stale walk alive, gets the
 * same answer as a forged rung: null, which the route reads as "no cursor" and serves the strict first page.
 */
export async function signRankedFeedCursor(c: RankedFeedCursor, secret: string | null): Promise<string> {
  const body = encodeRankedFeedCursor(c);
  if (!secret) return body;
  return `${body}|${await signatureFor(body, secret)}`;
}

/** Parses a ranked cursor only if it is signed with this secret. Null for anything else, exactly as the tail's does. */
export async function readRankedFeedCursor(raw: string | null | undefined, secret: string | null): Promise<RankedFeedCursor | null> {
  const parsed = parseRankedFeedCursor(raw);
  if (!parsed) return null;
  if (!secret) return null;
  // The signature covers every field before it, so the body is however many fields the tag says it has: five for the
  // r1 cursor a tab may still hold, six for an r2 cursor carrying the served names (29 Dec 2026).
  const parts = String(raw).split("|");
  const bodyLen = parts[0] === "r2" ? 6 : 5;
  if (parts.length !== bodyLen + 1) return null;
  const body = parts.slice(0, bodyLen).join("|");
  const expected = await signatureFor(body, secret);
  if (!signaturesMatch(parts[bodyLen], expected)) return null;
  return parsed;
}
