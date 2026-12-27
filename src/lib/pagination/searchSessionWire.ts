/**
 * Stable search pagination (owner decision for #1147, 4 Dec: YES). Wires the merged #892 session engine
 * (feedSession.ts) into /api/jobs/search behind SEARCH_STABLE_PAGINATION_ENABLED (strict "true", default OFF).
 *
 * - Session: page 1 freezes the ordered membership (page 1's own rows, then the rest of the same query, at most
 *   MAX_MEMBERS ids) and returns one signed continuation per later page in the response BODY. The client sends the
 *   continuation for page k in the `x-search-session` request HEADER (never the URL). Page k serves survivors of
 *   exactly those ids, in frozen order, so a job whose verified flag or posted_at changes between pages is neither
 *   skipped nor repeated. Needs FEED_SESSION_SECRET (>= 32 chars); without it, or on any rejected token, the route
 *   uses today's keyset cursor unchanged.
 * - Cursor hardening: a boundary posted_at in a non-strict but unambiguous ISO shape (space separator, no zone,
 *   date only) is rewritten to strict ISO instead of becoming null (null made the next page undated-only).
 * Flag OFF: neither path runs; responses and requests are byte-identical.
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { POSTED_AT_REGEX } from "./cursor";
import { MAX_MEMBERS, openFeedSession, type SessionBinding } from "./feedSession";

export const STABLE_SEARCH_FLAG = "SEARCH_STABLE_PAGINATION_ENABLED";
export const SESSION_HEADER = "x-search-session";
const MIN_SECRET = 32;

/** The session secret, only when the flag is on and the secret is long enough. Otherwise null (today's path). */
export function sessionSecret(env: Record<string, string | undefined>, secretEnv: string): string | null {
  if (!isFlagEnabled(STABLE_SEARCH_FLAG, env)) return null;
  const s = env[secretEnv];
  return typeof s === "string" && s.length >= MIN_SECRET ? s : null;
}

/** What a continuation is bound to: the reader, their tier and every request param except paging. */
export function searchBinding(params: URLSearchParams, userId: string | null, tier: string, pageSize: number): SessionBinding {
  const kept = Array.from(params.entries())
    .filter(([k]) => k !== "cursor" && k !== "page" && k !== "pageSize")
    .sort(([a, av], [b, bv]) => (a === b ? (av < bv ? -1 : av > bv ? 1 : 0) : a < b ? -1 : 1))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
  return { surface: "search", user: userId ?? "guest", tier, params: kept, pageSize };
}

const LOOSE_TS = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?))?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * Cursor key for a boundary row. OFF: unchanged. ON: space separator -> "T", missing time ->
 * 00:00:00, missing zone -> Z, short zone "+00" -> "+00:00" (Postgres prints a zone for timestamptz; a zoneless value is a plain timestamp, where
 * the zone is ignored). Fractional digits are kept exactly. Anything else is returned unchanged.
 */
export function cursorPostedAt<T>(value: T, on: boolean): T | string {
  if (!on || typeof value !== "string") return value;
  const m = LOOSE_TS.exec(value.trim());
  if (!m) return value;
  // Zone as "+hh:mm": decodeCursor (and Date.parse) reject Postgres's short "+00". Same instant, digits kept.
  const zone = !m[3] ? "Z" : m[3] === "Z" ? "Z" : m[3].length === 3 ? `${m[3]}:00` : m[3].includes(":") ? m[3] : `${m[3].slice(0, 3)}:${m[3].slice(3)}`;
  const iso = `${m[1]}T${m[2] ?? "00:00:00"}${zone}`;
  return POSTED_AT_REGEX.test(iso) && !Number.isNaN(Date.parse(iso)) ? iso : value;
}

export interface OpenedSearchSession {
  continuation: string[];
  pageCount: number;
  capped: boolean;
}

/**
 * Page 1's served ids first (exactly as shown), then the rest of the frozen query in order, at most MAX_MEMBERS.
 * Returns null when there is no later page to sign. Caller guarantees page1Ids.length === pageSize.
 */
export async function openSearchSession(o: {
  page1Ids: string[];
  membershipIds: string[];
  moreBeyondFetch: boolean;
  binding: SessionBinding;
  secret: string;
  pageSize: number;
  now: number;
}): Promise<OpenedSearchSession | null> {
  const first = new Set(o.page1Ids);
  const all = [...o.page1Ids, ...o.membershipIds.filter((id) => !first.has(id))];
  const ordered = all.slice(0, MAX_MEMBERS);
  const s = await openFeedSession({
    orderedIds: ordered,
    binding: o.binding,
    secret: o.secret,
    pageSize: o.pageSize,
    now: o.now,
    moreBeyondCap: o.moreBeyondFetch || all.length > MAX_MEMBERS,
  });
  if (s.continuation.length === 0) return null;
  return { continuation: s.continuation, pageCount: s.pageCount, capped: s.capped };
}

// ---- client side (src/lib/jobs/service.ts) ----
// In memory only (never storage, never the URL): the continuations of the last page-1 search that opened a session.
let held: { key: string; tokens: string[]; next: number } | null = null;
const queryKey = (params: URLSearchParams) => {
  const p = new URLSearchParams(params);
  p.delete("cursor");
  p.delete("page");
  return p.toString();
};

/** The continuation to send for this request, or null (page 1, another query, or no session held). */
export function sessionTokenFor(params: URLSearchParams): string | null {
  if (!held || !params.get("cursor") || held.key !== queryKey(params)) return null;
  return held.tokens[held.next] ?? null;
}

/** Keeps a new session from page 1, advances after a served session page, and drops it on any other response. */
export function rememberSearchSession(params: URLSearchParams, json: { session?: { continuation?: unknown; page?: unknown } } | null | undefined): void {
  const s = json?.session;
  if (s && Array.isArray(s.continuation) && s.continuation.every((t) => typeof t === "string")) {
    held = { key: queryKey(params), tokens: s.continuation as string[], next: 0 };
  } else if (s && typeof s.page === "number" && held && held.key === queryKey(params)) {
    held.next = s.page - 1; // continuation[i] is page i + 2
  } else {
    held = null;
  }
}

export function resetSearchSessionForTests(): void {
  held = null;
}
