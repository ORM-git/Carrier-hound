/**
 * The one place a Sentry payload is scrubbed.
 *
 * The old hook was written for the fields it knew: it deleted
 * `event.user.ip_address`, `email`, `username` and `id`, and it deleted four
 * header names. Every copy the SDK puts *next to* those fields survived:
 *
 *   - `event.request.headers` keeps the client address under any of the twelve
 *     names `@sentry/core`'s `ipHeaderNames` recognises (`X-Real-IP`,
 *     `True-Client-Ip`, `X-Client-IP`, `Forwarded`, `X-Vercel-Forwarded-For`,
 *     `Fly-Client-IP`, ...). The hook knew four of the twelve, in one spelling.
 *   - Spans carry the same four values as semantic attributes
 *     (`user.ip_address`, `user.email`, `user.name`, `user.id`), and
 *     `beforeSend` never sees a span; with the SDK's default span streaming,
 *     `beforeSendSpan` is the hook that does.
 *   - A tag, context, extra field or breadcrumb that holds one of the four
 *     values is the same fact under a name the hook had never been told about.
 *
 * So this module does not match a fixed list of field names and stop there. It
 * walks the whole payload and removes the four kinds of value wherever they
 * sit, and it also redacts anything that *is* an IP address, an email address
 * or a UUID, whatever it is called. A tag that appears tomorrow as `ip`,
 * `client_ip`, `forwarded_for` or `zzz` fails on its value, not on its name.
 *
 * What has no shape cannot be caught that way: a username is just a word, so a
 * username is still matched by key name. Everything else is caught by value.
 *
 * Pure and dependency-free on purpose. The browser init, both server inits, the
 * cron reporter and the suites all import it, so nothing here may import
 * `@sentry/nextjs`, read `process.env`, or throw on a malformed payload.
 */

/** What replaces a removed value. Matches the marker the breadcrumb scrub already used. */
export const REDACTED = "[REDACTED]";

type UnknownRecord = Record<string, unknown>;

/**
 * Keys that carry the event's own identity. Redacting one of these would break
 * the event instead of fixing it: `event_id` is what the envelope header names,
 * `trace_id`/`span_id` are what join a span to its trace, and `type`,
 * `mechanism` and `version` are shapes rather than data.
 */
const STRUCTURAL_KEYS: ReadonlySet<string> = new Set([
  "event_id",
  "trace_id",
  "span_id",
  "parent_span_id",
  "segment_id",
  "previous_trace",
  "sdk",
  "platform",
  "release",
  "dist",
  "environment",
  "level",
  "type",
  "timestamp",
  "start_timestamp",
  "end_timestamp",
  "transaction",
  "fingerprint",
  "culprit",
  "mechanism",
  "lineno",
  "colno",
  "in_app",
  "abs_path",
  "package",
  "version",
  "status",
]);

/**
 * The token/secret family the hook already redacted in breadcrumbs, kept
 * verbatim (`cookie` added: the hook deleted the cookie *header*, so a cookie
 * in breadcrumb data was the same secret one container over).
 */
const SECRET_KEY = /token|key|secret|password|auth|jwt|cookie/i;

/**
 * Key names that mean "client address", normalised to letters and digits only.
 * This is `ipHeaderNames` from `@sentry/core` plus the ordinary spellings
 * (`ip`, `ip_address`, `remote_addr`, `client_addr`).
 */
const IP_KEY_FORMS: ReadonlySet<string> = new Set([
  "ip",
  "ips",
  "ipv4",
  "ipv6",
  "ipaddr",
  "ipaddress",
  "remoteaddr",
  "remoteaddress",
  "clientaddr",
  "clientaddress",
  "clientip",
  "xclientip",
  "trueclientip",
  "realip",
  "xrealip",
  "connectingip",
  "cfconnectingip",
  "clusterclientip",
  "xclusterclientip",
  "flyclientip",
  "fastlyclientip",
  "forwarded",
  "forwardedfor",
  "xforwarded",
  "xforwardedfor",
  "vercelforwardedfor",
  "xvercelforwardedfor",
]);

const USERNAME_KEY_FORMS: ReadonlySet<string> = new Set([
  "username",
  "login",
  "handle",
  "nickname",
  "nick",
  "screenname",
]);

const MAX_DEPTH = 16;

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const IPV4_RE = /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g;
const IPV6_CANDIDATE_RE = /[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function isPlainObject(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Splits a key into lower-case words: `X-Forwarded-For`, `xForwardedFor`, `x_forwarded_for`. */
function keyForms(key: string): { tokens: string[]; joined: string } {
  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
  return { tokens, joined: tokens.join("") };
}

function isIdentityKey(key: string): boolean {
  const { tokens, joined } = keyForms(key);
  if (joined === "") return false;
  // Client address.
  if (IP_KEY_FORMS.has(joined) || tokens.includes("ip")) return true;
  // Email address.
  if (joined.includes("email") || joined === "mail" || tokens.includes("email")) return true;
  // Username.
  if (USERNAME_KEY_FORMS.has(joined)) return true;
  if (tokens.includes("user") && (tokens.includes("name") || tokens.includes("id"))) return true;
  // User id.
  if (joined === "userid" || joined === "uid") return true;
  return false;
}

/** True when a key names something this scrubber removes: the four fields, or a token/secret. */
export function isSensitiveKey(key: string): boolean {
  if (STRUCTURAL_KEYS.has(key)) return false;
  return SECRET_KEY.test(key) || isIdentityKey(key);
}

function isIpv4(a: string, b: string, c: string, d: string): boolean {
  return [a, b, c, d].every((part) => {
    const n = Number(part);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function isIpv6(candidate: string): boolean {
  if (candidate.length < 3 || candidate.length > 45) return false;
  if (!candidate.includes(":")) return false;
  const groups = candidate.split(":");
  const hasDoubleColon = candidate.includes("::");
  if (!hasDoubleColon && groups.length !== 8) return false;
  if (hasDoubleColon && groups.length > 9) return false;
  // Without `::` a run of decimal groups is a clock or a date, not an address.
  if (!hasDoubleColon && !/[a-fA-F]/.test(candidate)) return false;
  return true;
}

/** True when the whole value is one address, in either family. */
function isWholeAddress(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === "") return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (v4) return isIpv4(v4[1], v4[2], v4[3], v4[4]);
  return isIpv6(trimmed);
}

/**
 * Redacts addresses, email addresses and UUIDs inside one string. Substring
 * matching is what removes an address that travelled inside a message (the
 * shared rate limiter puts its key, `ai:ip:<address>`, in the alert text) or
 * inside a `Forwarded` header value.
 */
export function redactString(input: string): string {
  if (typeof input !== "string" || input === "") return input;
  if (isWholeAddress(input)) return REDACTED;

  let out = input;
  if (out.includes("@")) out = out.replace(EMAIL_RE, REDACTED);
  if (out.includes(".")) {
    out = out.replace(IPV4_RE, (match, a: string, b: string, c: string, d: string) =>
      isIpv4(a, b, c, d) ? REDACTED : match
    );
  }
  if (out.includes(":")) out = out.replace(IPV6_CANDIDATE_RE, (m) => (isIpv6(m) ? REDACTED : m));
  if (out.includes("-")) out = out.replace(UUID_RE, REDACTED);
  return out;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Redacts the values of query parameters whose *names* are sensitive. An
 * address, email or id in a query string has a shape and is caught anyway;
 * a username does not, so `?login=<username>` is caught here by name.
 */
function redactQueryPairs(input: string): string {
  return input
    .split("&")
    .map((pair) => {
      const separator = pair.indexOf("=");
      if (separator < 0) return redactString(pair);
      const name = pair.slice(0, separator);
      const decodedName = safeDecode(name);
      if (isSensitiveKey(decodedName) || isSensitiveKey(decodedName.replace(/\[\]$/, ""))) {
        return `${name}=${REDACTED}`;
      }
      const decodedValue = safeDecode(pair.slice(separator + 1));
      const cleaned = redactString(decodedValue);
      return cleaned === decodedValue ? pair : `${name}=${encodeURIComponent(cleaned)}`;
    })
    .join("&");
}

/** A URL: the part before the query is scrubbed as text, the query by name and by value. */
function redactUrl(value: string): string {
  const queryAt = value.indexOf("?");
  if (queryAt < 0) return redactString(value);
  return (
    redactString(value.slice(0, queryAt)) +
    value.slice(queryAt, queryAt + 1) +
    redactQueryPairs(value.slice(queryAt + 1))
  );
}

/**
 * Replaces every value under a sensitive key, keeping the container's shape so
 * a span attribute still looks like `{ value, type }` after the value is gone.
 */
function redactAll(value: unknown): unknown {
  if (typeof value === "string") return REDACTED;
  if (Array.isArray(value)) return value.map((item) => redactAll(item));
  if (isPlainObject(value)) {
    const out: UnknownRecord = {};
    for (const key of Object.keys(value)) {
      // An attribute's declared type is not the value and is not PII.
      out[key] =
        key === "type" && typeof value[key] === "string" ? value[key] : redactAll(value[key]);
    }
    return out;
  }
  if (value === null || value === undefined) return value;
  return REDACTED;
}

/** Removes sensitive headers outright, then scrubs what is left. */
function scrubHeaders(headers: UnknownRecord, seen: WeakSet<object>): void {
  for (const name of Object.keys(headers)) {
    if (isSensitiveKey(name)) {
      delete headers[name];
      continue;
    }
    const value = headers[name];
    if (typeof value === "string") {
      const cleaned = redactString(value);
      if (cleaned !== value) headers[name] = cleaned;
      continue;
    }
    headers[name] = scrubValue(value, 1, seen);
  }
}

function scrubValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return redactString(value);
  if (Array.isArray(value)) {
    if (seen.has(value)) return value;
    seen.add(value);
    for (let index = 0; index < value.length; index += 1) {
      value[index] = scrubValue(value[index], depth + 1, seen);
    }
    return value;
  }
  if (isPlainObject(value)) return scrubObject(value, depth + 1, seen);
  return value;
}

function scrubObject(target: UnknownRecord, depth: number, seen: WeakSet<object>): UnknownRecord {
  if (depth > MAX_DEPTH || seen.has(target)) return target;
  seen.add(target);
  for (const key of Object.keys(target)) {
    if (STRUCTURAL_KEYS.has(key)) continue;
    const value = target[key];
    if (key === "headers" && isPlainObject(value)) {
      scrubHeaders(value, seen);
      continue;
    }
    if ((key === "url" || key === "query_string") && typeof value === "string") {
      target[key] = key === "url" ? redactUrl(value) : redactQueryPairs(value);
      continue;
    }
    if (isSensitiveKey(key)) {
      target[key] = redactAll(value);
      continue;
    }
    target[key] = scrubValue(value, depth, seen);
  }
  return target;
}

/**
 * The four field names the hook was written for. They are deleted, not
 * redacted, exactly as before: on `event.user` the absence of the field is the
 * contract the old hook kept, and the walker below covers every other copy.
 */
const USER_IDENTITY_FIELDS = ["ip_address", "email", "username", "id"] as const;

/**
 * Scrubs one error or message event in place and returns it. Safe on anything
 * the SDK might hand over: a non-object comes back untouched.
 *
 * `user` is dropped entirely once those four fields were the only thing it
 * held, so an event cannot carry an empty user object that a reader would take
 * for a user it knows something about.
 */
export function scrubSentryEvent<T extends object>(event: T): T {
  if (!isPlainObject(event)) return event;
  const root = event as UnknownRecord;
  scrubObject(root, 0, new WeakSet<object>());
  const user = root.user;
  if (isPlainObject(user)) {
    for (const field of USER_IDENTITY_FIELDS) delete user[field];
    if (Object.keys(user).length === 0) delete root.user;
  }
  return event;
}

/**
 * Scrubs one span in place and returns it. Same rules as an event; spans are
 * where `user.ip_address`, `user.email`, `user.name` and `user.id` live as
 * semantic attributes, and `beforeSend` never sees them.
 */
export function scrubSentrySpan<T extends object>(span: T): T {
  if (!isPlainObject(span)) return span;
  scrubObject(span as UnknownRecord, 0, new WeakSet<object>());
  return span;
}
