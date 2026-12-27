/**
 * The guest demo's session token: the ten job ids a visitor may see unmasked, for fifteen minutes.
 *
 * Owner, 14 Dec: a guest who takes the demo sees the five follow-up steps with every card unblocked, then signs up.
 * That data cannot come from the guest feed, which withholds location and salary from every guest, so the demo needs
 * a scoped read of its own: the session names ten ids and the read route serves exactly those, unmasked. The ids
 * have to be unforgeable, because a token the browser can edit is the whole paywall - any guest could ask for any
 * job's real salary by changing an id.
 *
 * So the ids are signed, not stored: HMAC-SHA256 over the payload, keyed from a secret the browser never sees. No
 * table, no migration, nothing to clean up when the demo goes dark. The lifetime is the session's own (fifteen
 * minutes), which is the tour plus the pricing return and nothing more.
 *
 * Web Crypto only: the routes run on the edge, where node:crypto is not available. The same functions run under
 * vitest in node, so the token logic is tested without a route.
 */

/** Fifteen minutes: the tour, the pricing return, and a margin. After that the funnel falls back to sign-up. */
export const DEMO_SESSION_TTL_SECONDS = 900;

/**
 * How many rows the tour shows - the one number to change if the demo's weight ever changes.
 *
 * Owner, 14 Dec: "not everything, the first 5 to 10 cards, all with full real data." Ten, at the top of that range, and
 * every one of them unmasked. This is the session's ceiling as well as the query's limit: the read route serves nothing
 * outside the token, so moving this one number moves the whole demo.
 *
 * Owner, 19 Dec: a guest gets a taste, not the shelf. That is a narrower rule than this ceiling, so it has its own
 * number below rather than pulling this one down under the signed-in tour, whose pool this still sizes.
 */
export const DEMO_SESSION_MAX_IDS = 30;

/**
 * How many rows a guest's session names.
 *
 * The demo is three open cards followed by a masked list that keeps going, so this is a page length rather than a
 * taste: it is bounded by the sample's own size per category (thirty, see scripts/generate-demo-sample.mjs) and by
 * DEMO_SESSION_MAX_IDS. Kept apart from that ceiling because the ceiling also sizes the signed-in tour's pool.
 */
export const DEMO_GUEST_MAX_IDS = 30;

/**
 * How many of those a guest sees in full.
 *
 * The rule this implements: the first cards open with full detail, every card after them masked. It is a count of open
 * cards from the top of the session's ids, which is what the session's `w` field carries.
 *
 * Five, because that is the owner's number. 18 Dec 2026 (app chat): "Jo catagory pick karega uska 5 jobs" - five real
 * jobs from the chosen category, the rest masked. The 19 Dec note below kept a guest to a taste; five is still a taste
 * against a thirty-row page, so that protection survives the count going up from the three it was briefly set to.
 */
export const DEMO_GUEST_OPEN_IDS = 5;

/** Domain separation, so this key can never collide with another use of the same secret. */
const KEY_LABEL = "cm-demo-session-v1";

type DemoPayload = {
  /** Version, so a later shape can be told apart rather than guessed at. */
  v: 1;
  /** The category the ten were chosen for, or "" when the session picked them across the catalog. */
  c: string;
  /** The ten job ids, in the order the tour shows them. */
  i: string[];
  /** Expiry, epoch milliseconds. */
  e: number;
  /**
   * How many of the ids this session leaves open, from the top. Absent on a guest session, where every id is open -
   * the guest demo is the whole tour with nothing masked. A signed-in reader's session carries the number the tour's
   * own state decided, so the read route never has to ask who is asking: the signed token is the answer.
   */
  w?: number;
  /**
   * Score mode: "dummy" when the tour's numbers are the fixed placeholders, absent when they are real.
   *
   * Owner, 16 Dec 2026: the demo's score is a dummy. The mode is decided once, at the mint, from the account's own
   * state, and signed into the token - so the read route never has to trust the page for it and a client cannot ask
   * for real numbers by editing a request. Absent means real, which is what every token minted before today means.
   */
  s?: "dummy" | "real";
  /**
   * Guest session: minted for a visitor with no account. Its first page is served from the pinned sample
   * (src/lib/demo/demoSample.ts); the pages after it read the corpus with every identity field stripped. The flag is
   * signed rather than inferred, because it decides which of those two a read is allowed to do.
   */
  g?: true;
  /**
   * The guest session's own id, and the thing the corpus page cap counts against (owner, 19 Dec: the list must not end,
   * and the cap is per session rather than global). Signed like everything else, so a caller cannot move its own count
   * by editing the token, and random at the mint so two sessions cannot share a count.
   */
  sid?: string;
};

const encoder = new TextEncoder();

/** A random, signed session id. Not a secret and not a credential: it only names a count. */
function newSessionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(`${KEY_LABEL}:${secret}`));
  return crypto.subtle.importKey("raw", digest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function sign(body: string, secret: string): Promise<string> {
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return toBase64Url(new Uint8Array(signature));
}

/** Length-independent comparison of two signatures, so a wrong token cannot be found byte by byte. */
function signaturesMatch(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface MintDemoSessionInput {
  ids: string[];
  category: string;
  /** The signing secret. Server-only; never sent to the browser. */
  secret: string;
  /** Epoch milliseconds, for tests. */
  now?: number;
  /** How many of the ids the tour leaves open, from the top. Omitted for a guest session: all of them are open. */
  openCards?: number;
  /**
   * "dummy" when the rows must carry the placeholder score. Decided here, at the mint, from the account's own state:
   * an account with no usable resume of its own gets the dummy, because a number it never earned is not its score.
   */
  scoreMode?: "dummy" | "real";
  /** True only for the guest demo. Signed into the token; never taken from the request. */
  guest?: boolean;
  /** The guest session's id. Generated when a guest session is minted without one; ignored for a signed-in session. */
  sessionId?: string;
}

/**
 * Signs the ids into a token. Throws on an empty set or more than ten ids: both are caller bugs, and a token that
 * means nothing should not be minted quietly.
 *
 * The category is allowed to be empty since 15 Dec: the demo no longer asks the guest to pick one, so the session the
 * route mints carries whatever the route resolved - nothing at all in the normal case - and the token stays the same
 * shape either way.
 */
export async function mintDemoSession(input: MintDemoSessionInput): Promise<string> {
  const { ids, category, secret, now = Date.now(), openCards, scoreMode, guest, sessionId } = input;
  if (!secret) throw new Error("demo session needs a signing secret");
  if (ids.length === 0) throw new Error("demo session needs at least one id");
  if (ids.length > DEMO_SESSION_MAX_IDS) throw new Error(`demo session holds at most ${DEMO_SESSION_MAX_IDS} ids`);
  if (ids.some((id) => typeof id !== "string" || !id)) throw new Error("demo session ids must be non-empty strings");
  if (openCards !== undefined && (!Number.isInteger(openCards) || openCards < 0 || openCards > ids.length)) {
    throw new Error("demo session open-card count must be between 0 and the number of ids");
  }
  const payload: DemoPayload = {
    v: 1,
    c: category,
    i: ids,
    e: now + DEMO_SESSION_TTL_SECONDS * 1000,
    ...(openCards === undefined ? {} : { w: openCards }),
    ...(scoreMode === "dummy" || scoreMode === "real" ? { s: scoreMode } : {}),
    ...(guest === true ? { g: true as const } : {}),
    ...(guest === true ? { sid: sessionId || newSessionId() } : {}),
  };
  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  return `${body}.${await sign(body, secret)}`;
}

export interface VerifiedDemoSession {
  ids: string[];
  category: string;
  /**
   * "dummy" when the rows must carry the placeholder score, "real" when they may carry the computed one.
   *
   * A token that does not say (every token minted before 16 Dec 2026) reads as "dummy": the failure this must never
   * have is a number shown as a reader's own score that was never computed from their resume, and defaulting the other
   * way would let a token in flight do exactly that for its remaining fifteen minutes.
   */
  scoreMode: "dummy" | "real";
  /** True when this token was minted for a guest: the sample's page first, then the stripped corpus pages. */
  guest: boolean;
  /** The guest session's id, when the token carries one. Absent on signed-in tokens and on tokens minted before it. */
  sessionId?: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** How many of the ids the tour leaves open, from the top. Undefined means every id is open (a guest session). */
  openCards?: number;
}

/**
 * Returns the session the token names, or null. Null covers every refusal the caller does not need told apart: a
 * malformed token, a forged signature, an expired one, or a payload whose shape is not this version's.
 */
export async function verifyDemoSession(
  token: string,
  options: { secret: string; now?: number }
): Promise<VerifiedDemoSession | null> {
  const { secret, now = Date.now() } = options;
  if (!secret || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;

  const expected = await sign(body, secret);
  if (!signaturesMatch(signature, expected)) return null;

  const bytes = fromBase64Url(body);
  if (!bytes) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (record.v !== 1) return null;
  const category = record.c;
  const ids = record.i;
  const expiresAt = record.e;
  if (typeof category !== "string") return null;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > DEMO_SESSION_MAX_IDS) return null;
  if (ids.some((id) => typeof id !== "string" || !id)) return null;
  if (expiresAt <= now) return null;
  const openCards = record.w;
  if (
    openCards !== undefined &&
    (typeof openCards !== "number" || !Number.isInteger(openCards) || openCards < 0 || openCards > ids.length)
  ) {
    return null;
  }
  const scoreFlag = record.s;
  if (scoreFlag !== undefined && scoreFlag !== "dummy" && scoreFlag !== "real") return null;
  return {
    ids: ids as string[],
    category,
    expiresAt,
    // Absent is dummy: the only tokens without a mode are the ones minted before 16 Dec 2026, and the failure this
    // must never have is printing a number as the reader's own that no resume of theirs produced.
    scoreMode: scoreFlag === "real" ? "real" : "dummy",
    guest: record.g === true,
    ...(typeof record.sid === "string" && record.sid ? { sessionId: record.sid } : {}),
    ...(openCards === undefined ? {} : { openCards: openCards as number }),
  };
}
