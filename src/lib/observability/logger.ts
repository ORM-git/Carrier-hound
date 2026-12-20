/**
 * Structured JSON logging (one JSON object per line, stdout).
 *
 * Design:
 * - zero-dependency, safe in edge and Node runtimes (uses only console.*)
 * - every line carries: ts (ISO-8601), level, msg, plus flat context fields
 * - child() binds persistent context (route, requestId, job, ...)
 * - secrets are redacted: any context key whose name matches the
 *   REDACTED_KEY_PATTERN (password, token, secret, authorization, cookie,
 *   api key, session, cvv, ...) is replaced with "[REDACTED]" before output
 * - LOG_LEVEL env filters output ("debug" | "info" | "warn" | "error" |
 *   "silent"); default "info". Unknown values fall back to "info".
 * - output is newline-safe: values are JSON.stringify'd, so a single log
 *   call always produces exactly one line
 *
 * Adoption is opt-in per route/module; existing console.* calls keep
 * working. See docs/structured-logging.md.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogContext = Record<string, unknown>;

/** Keys whose values must never be logged (case-insensitive). */
const REDACTED_KEY_PATTERN =
  /pass(word|wd)?|secret|token|authorization|cookie|api[-_]?key|session|cvv|cvc|otp|private/i;

const REDACTED = "[REDACTED]";

export interface LogRecord {
  ts: string;
  level: LogLevel;
  msg: string;
  [key: string]: unknown;
}

/** Injectable sink: one call per fully-formed JSON line. Defaults to console. */
export type LogSink = (line: string, level: LogLevel) => void;

const defaultSink: LogSink = (line, level) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

function resolveMinLevel(envValue: string | undefined): number {
  if (envValue === "silent") return Number.POSITIVE_INFINITY;
  if (envValue && Object.prototype.hasOwnProperty.call(LEVEL_ORDER, envValue)) return LEVEL_ORDER[envValue as LogLevel];
  return LEVEL_ORDER.info;
}

/**
 * Credential shapes scrubbed out of an error's message (and a cause's) before it is logged.
 *
 * A backstop, not a guarantee. Redaction in this logger is key-based, so a secret a service interpolates into an error
 * message is not caught by it - and a thrown Error now logs its message where it used to serialise to `{}` (row 245),
 * so a message is a new place a credential can appear. These are the shapes the services this app talks to actually
 * emit: OpenAI/Groq `sk-`, GitHub `ghp_`/`gho_`/`github_pat_`, Slack `xoxb-` and friends, a `Bearer` header, a JWT, and
 * a credential in a query string or a JSON fragment. Deliberately narrow: a scrubber that aims at everything gets
 * clever and starts eating stack frames and ordinary prose.
 */
const SECRET_VALUE_PATTERNS: Array<[RegExp, string]> = [
  // Prefixed API keys: sk-…, sk_…, ghp_…, gho_…, github_pat_…, xoxb-… (and the sibling Slack prefixes).
  [/\b(?:sk[-_][A-Za-z0-9_-]{8,}|gh[pou]_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[baprs]-[A-Za-z0-9-]{8,})/g, "[REDACTED]"],
  // An Authorization header's value. The scheme stays: it says what was present without saying what it was.
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]"],
  // A JWT: three base64url segments, the first starting eyJ ({"a…).
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED]"],
  // A credential in a query string or form body: the key stays, the value goes.
  [/\b(apikey|api_key|token|secret|password)=([^&\s"'\\]{4,})/gi, "$1=[REDACTED]"],
  // The same in a JSON fragment.
  [/"(apikey|api_key|token|secret|password)"\s*:\s*"([^"]{4,})"/gi, '"$1":"[REDACTED]"'],
];

function scrubSecretValues(text: string): string {
  let out = text;
  for (const [pattern, replacement] of SECRET_VALUE_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

/**
 * Frames kept from a thrown error's stack.
 *
 * A thrown bug is identified by its top frames; the tail is the runtime's own call chain through node_modules and
 * turns one log line into thousands of characters. Three matches routeErrorContext's trimming, so the same error read
 * in two places looks the same.
 */
const MAX_ERROR_STACK_FRAMES = 3;

/**
 * A thrown Error, as log context.
 *
 * `message` and `stack` are non-enumerable on an Error, so the property walk in redactContext emitted `{}` for one -
 * every thrown exception in this codebase logged as an empty object (20 Dec: a TDZ ReferenceError disappeared inside
 * a catch that logged `{ error: err }`, and the line above it named a stage that had not failed). Name and message
 * always; the stack trimmed to its top frames.
 *
 * The Error's own enumerable fields go through the same walk as any other context, so a token-bearing object stays
 * redacted. `cause` is non-enumerable on a native Error, so it is read explicitly rather than found by the walk.
 *
 * Redaction here is key-based, so nothing inside `message` would be caught by it; the message goes through
 * scrubSecretValues first, which is a narrow backstop for the credential shapes these services emit, not a guarantee.
 */
function redactError(err: Error, refs: WeakSet<object>): Record<string, unknown> {
  const out: Record<string, unknown> = { name: err.name, message: scrubSecretValues(err.message) };
  const frames = typeof err.stack === "string"
    ? err.stack.split("\n").slice(1).map((line) => line.trim()).filter(Boolean).slice(0, MAX_ERROR_STACK_FRAMES)
    : [];
  if (frames.length > 0) out.stack = frames.join(" | ");
  for (const [key, value] of Object.entries(err)) {
    out[key] = REDACTED_KEY_PATTERN.test(key) ? REDACTED : redactContext(value, refs);
  }
  const cause = (err as { cause?: unknown }).cause;
  if (cause !== undefined && out.cause === undefined) out.cause = redactContext(cause, refs);
  return out;
}

/** Deep-redact a context object. Never throws (circular-safe). */
export function redactContext(input: unknown, seen?: WeakSet<object>): unknown {
  const refs = seen ?? new WeakSet<object>();
  if (typeof input === "bigint") return input.toString();
  if (typeof input === "function" || typeof input === "symbol" || typeof input === "undefined") return String(input);
  if (typeof input === "number" && !Number.isFinite(input)) return String(input);
  if (input === null || typeof input !== "object") return input;
  if (refs.has(input as object)) return "[CIRCULAR]";
  if (input instanceof Error) return redactError(input, refs);
  refs.add(input as object);
  if (Array.isArray(input)) return input.map((v) => redactContext(v, refs));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (REDACTED_KEY_PATTERN.test(k)) {
      out[k] = REDACTED;
    } else {
      out[k] = redactContext(v, refs);
    }
  }
  return out;
}

export interface Logger {
  debug(msg: string, context?: LogContext): void;
  info(msg: string, context?: LogContext): void;
  warn(msg: string, context?: LogContext): void;
  error(msg: string, context?: LogContext): void;
  /** Bind persistent context; never mutates the parent. */
  child(context: LogContext): Logger;
  /** Current minimum level (numeric). */
  minLevel(): number;
}

export interface LoggerOptions {
  /** Bound context copied into every record. */
  context?: LogContext;
  /** Output sink (tests inject a capture array). */
  sink?: LogSink;
  /** Explicit minimum level; defaults to LOG_LEVEL env then "info". */
  level?: LogLevel | "silent";
  /** Clock override for deterministic tests. */
  now?: () => Date;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const sink = options.sink ?? defaultSink;
  const baseContext = options.context ? { ...options.context } : {};
  const now = options.now ?? (() => new Date());
  const envLevel = options.level ?? process.env.LOG_LEVEL;
  const min = typeof envLevel === "string" && Object.prototype.hasOwnProperty.call(LEVEL_ORDER, envLevel)
    ? LEVEL_ORDER[envLevel as LogLevel]
    : envLevel === "silent"
      ? Number.POSITIVE_INFINITY
      : resolveMinLevel(process.env.LOG_LEVEL);

  function emit(level: LogLevel, msg: string, context?: LogContext): void {
    if (LEVEL_ORDER[level] < min) return;
    const merged: Record<string, unknown> = { ...baseContext, ...(context ?? {}) };
    const record: LogRecord = {
      ...(redactContext(merged) as Record<string, unknown>),
      // Envelope fields belong to the logger, never caller context.
      ts: now().toISOString(),
      level,
      msg: String(msg),
    };
    // JSON.stringify never throws here: circular refs already replaced.
    sink(JSON.stringify(record), level);
  }

  return {
    debug: (msg, context) => emit("debug", msg, context),
    info: (msg, context) => emit("info", msg, context),
    warn: (msg, context) => emit("warn", msg, context),
    error: (msg, context) => emit("error", msg, context),
    child: (context) =>
      createLogger({
        ...options,
        context: { ...baseContext, ...context },
        sink,
        now,
        level: options.level,
      }),
    minLevel: () => min,
  };
}

/** Shared app-wide logger (reads LOG_LEVEL once per call site import). */
export const logger = createLogger();
