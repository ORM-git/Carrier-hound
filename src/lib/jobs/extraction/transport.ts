/**
 * The model call, on both transports, with nothing about Supabase in it.
 *
 * Kept out of the worker so a harness can run a real row end to end without a database client: the worker could not be
 * executed locally on 22 Dec because @supabase/supabase-js will not install in the sandbox, and a transport that can
 * only be exercised by pushing to main is a transport nobody has tested.
 *
 *   space - EXTRACT_URL points at the server in space/, which runs the model on the same box and answers the contract.
 *   groq  - GROQ_API_KEYS, for when no server is available. Same prompt, same contract, same validator.
 */
import { SYSTEM_PROMPT } from "./prompt";

export interface ModelResponse {
  extraction: unknown;
  dropped_unevidenced: number;
  seconds: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: { repo?: string; file?: string };
  /** The key that served the call, so the pacer can charge the cost to the key that paid it. */
  key?: string;
}

/**
 * One numbered line per posting line, 1-based, tab separated. The prompt asks for line numbers and the validator
 * checks them against this same numbering, so it is produced in one place.
 */
export function numberedLines(text: string): string {
  return text.split("\n").map((line, i) => `${i + 1}\t${line}`).join("\n");
}

/** gpt-oss spends output tokens on reasoning before it writes anything; ask it for less and budget more. */
const REASONING_MODEL = /gpt-oss/i;

/**
 * Is this error the provider's problem or the row's?
 *
 * The distinction decides whether a row spends an attempt. A quota outage or a 5xx for ten minutes must cost nothing:
 * if those stamp attempts, every row served during the outage reaches its attempt ceiling and becomes unclaimable
 * while still being perfectly good. Only a row's own failure (a malformed object, a validator refusal) may cost it.
 */
export type ModelErrorKind = "provider" | "row";

export function classifyModelError(message: string): ModelErrorKind {
  // 429 quota, 5xx upstream, and the ways a dead endpoint presents: a timeout, a refused connection, a DNS failure.
  if (/\b(429|500|502|503|504)\b/.test(message)) return "provider";
  if (/timeout|timed out|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch failed|socket hang up/i.test(message)) return "provider";
  if (/every key refused/i.test(message)) return "provider";
  return "row";
}

export interface GroqOptions {
  keys: string[];
  model: string;
  fetchImpl?: typeof fetch;
  /**
   * How a refusal is waited out. A 429 carries `retry-after` when the provider means "not yet"; without it the wait is
   * a short exponential on the same key, because moving to the next key immediately just spends that key's headroom on
   * the same limit. Injected in tests so a cell does not sleep.
   */
  retry?: { attempts?: number; sleep?: (ms: number) => Promise<void>; now?: () => number };
}

/** The longest a single refusal may make a run wait; beyond this the run is better off stopping than stalling. */
const MAX_RETRY_WAIT_MS = 15_000;
const BASE_BACKOFF_MS = 500;

/**
 * `retry-after` is seconds or an HTTP date. Anything unparseable means "no advice", and the caller falls back to its
 * own backoff rather than guessing.
 */
export function parseRetryAfterMs(header: string | null | undefined, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.round(seconds * 1000), MAX_RETRY_WAIT_MS);
  const at = Date.parse(trimmed);
  if (!Number.isNaN(at)) return Math.min(Math.max(0, at - now), MAX_RETRY_WAIT_MS);
  return undefined;
}

/**
 * What the provider actually said. Storing only the status is why a 429 took an hour to diagnose on 23 Dec: the code
 * kept "429" and threw away "rate limit reached ... on tokens per minute", which is the sentence that names the fix.
 */
export async function readRefusalDetail(res: Response): Promise<string> {
  try {
    const text = (await res.text()).slice(0, 600);
    try {
      const parsed = JSON.parse(text) as { error?: { message?: string; code?: string; type?: string } };
      const parts = [parsed.error?.code ?? parsed.error?.type, parsed.error?.message].filter(Boolean);
      if (parts.length) return parts.join(": ").replace(/\s+/g, " ").slice(0, 160);
    } catch {
      // Not JSON; fall through to the raw text.
    }
    return text.replace(/\s+/g, " ").trim().slice(0, 160);
  } catch {
    return "";
  }
}

/** Tries each key in turn, waiting out a 429 or a 5xx on the key that gave it; anything else is fatal for the row. */
export async function extractViaGroq(text: string, opts: GroqOptions): Promise<ModelResponse> {
  const doFetch = opts.fetchImpl ?? fetch;
  const wait = opts.retry?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts = Math.max(1, opts.retry?.attempts ?? 2);
  const now = opts.retry?.now ?? Date.now;
  let lastError = "no key";
  for (const key of opts.keys) {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const res = await doFetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: opts.model,
          temperature: 0,
          top_p: 1,
          // 2048 was not enough on 22 Dec: a reasoning model spent the whole budget thinking and returned zero
          // characters with finish_reason=length, which the worker recorded as a model failure on a row that was fine.
          max_tokens: 4096,
          ...(REASONING_MODEL.test(opts.model) ? { reasoning_effort: "low" } : {}),
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            { role: "user", content: `Numbered posting lines:\n${numberedLines(text)}` },
          ],
        }),
        signal: AbortSignal.timeout(120_000),
      });

      if (res.status === 429 || res.status >= 500) {
        const detail = await readRefusalDetail(res);
        lastError = detail ? `${res.status} ${detail}` : `${res.status}`;
        const retryAfter = parseRetryAfterMs(res.headers?.get?.("retry-after") ?? null, now());
        const backoffMs = retryAfter ?? Math.min(BASE_BACKOFF_MS * 2 ** attempt, MAX_RETRY_WAIT_MS);
        // Wait the refusal out on the key that gave it. Moving straight to the next key spends that key's headroom on
        // the same limit and turns one refusal into two, which is what the 23 Dec runs did.
        if (attempt < attempts - 1) {
          await wait(backoffMs);
          continue;
        }
        break;
      }
      if (!res.ok) throw new Error(`groq returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
      const body = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      const raw = body.choices?.[0]?.message?.content ?? "";
      let extraction: unknown;
      try {
        extraction = JSON.parse(raw);
      } catch {
        // An empty answer is not a validation failure and must not read like one: measured 22 Dec, the same posting
        // that the pilot answered fine came back with zero characters on one call. Say so, with the finish reason.
        const finish = (body.choices?.[0] as { finish_reason?: string } | undefined)?.finish_reason ?? "unknown";
        throw new Error(`groq returned unparseable content (finish_reason=${finish}, ${raw.length} chars): ${raw.slice(0, 200)}`);
      }
      return {
        extraction,
        dropped_unevidenced: 0,
        seconds: 0,
        usage: { prompt_tokens: body.usage?.prompt_tokens, completion_tokens: body.usage?.completion_tokens },
        model: { repo: opts.model, file: "groq" },
        key,
      };
    }
  }
  throw new Error(`groq: every key refused the request (last ${lastError})`);
}

export interface SpaceOptions {
  baseUrl: string;
  authToken?: string | null;
  fetchImpl?: typeof fetch;
}

/** POST /extract on the server in space/, which owns the model and returns the contract's object. */
export async function extractViaSpace(text: string, opts: SpaceOptions): Promise<ModelResponse> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(`${opts.baseUrl.replace(/\/$/, "")}/extract`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.authToken ? { authorization: `Bearer ${opts.authToken}` } : {}),
    },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`model returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as ModelResponse;
}
