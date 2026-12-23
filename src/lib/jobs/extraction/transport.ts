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
  // A configuration fault, not this row's fault: it must never spend a row's attempt. The worker also checks the key
  // list before claiming, so this is the second line rather than the first.
  if (/no provider keys configured/i.test(message)) return "provider";
  return "row";
}

export interface GroqOptions {
  keys: string[];
  model: string;
  fetchImpl?: typeof fetch;
}

/** Tries each key in turn; a 429 or a 5xx moves to the next key, anything else is fatal for the row. */
export async function extractViaGroq(text: string, opts: GroqOptions): Promise<ModelResponse> {
  const doFetch = opts.fetchImpl ?? fetch;
  let lastError = "no key";
  for (const key of opts.keys) {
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
    if (res.status === 429 || res.status >= 500) { lastError = `${res.status}`; continue; }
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
      // An empty answer is not a validation failure and must not read like one: measured 22 Dec, the same posting that
      // the pilot answered fine came back with zero characters on one call. Say so, with the finish reason.
      const finish = (body.choices?.[0] as { finish_reason?: string } | undefined)?.finish_reason ?? "unknown";
      throw new Error(`groq returned unparseable content (finish_reason=${finish}, ${raw.length} chars): ${raw.slice(0, 200)}`);
    }
    return {
      extraction,
      dropped_unevidenced: 0,
      seconds: 0,
      usage: { prompt_tokens: body.usage?.prompt_tokens, completion_tokens: body.usage?.completion_tokens },
      model: { repo: opts.model, file: "groq" },
    };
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
