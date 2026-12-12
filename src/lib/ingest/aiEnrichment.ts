/**
 * Ingest-side AI enrichment: the one place `scripts/ingest.ts` asks a model for anything.
 *
 * Scope, deliberately narrow: the job's category, and nothing else. Salary and work authorisation already have
 * owners (scripts/enrich-jobs.mjs and src/lib/jobs/workAuthorizationRequirements.ts) and a second writer to the
 * same columns would fight them; classification has no such owner, and it is the field the rules get most wrong
 * on the rows they cannot read.
 *
 * Which rows go to the model: only the ones the rules left empty. `ambiguityOf` looks at what the deterministic
 * classifier produced - no category at all, or its neutral 'other' fallback - and anything else is settled and is
 * never sent. That is the honest gate: it is the rules' own silence, not a confidence score invented here, so a
 * row the rules answered wrongly stays rules-answered and is not silently re-labelled.
 *
 * What is enforced about the answer:
 *   - the slug must be one the rules can produce (`INGEST_AI_CATEGORIES`), so the column never grows a value the
 *     rest of the app does not know;
 *   - the answer carries a verbatim quote from the posting and the quote must appear in the posting. No quote, no
 *     write. This is the same anti-invention gate enrich-jobs.mjs uses.
 *
 * What is enforced about the run:
 *   - a row cap, a wall-clock budget and the pool's own cooling state. When any of them is reached the pass stops
 *     and the remaining rows keep their rules answer. Nothing here waits for a quota to come back, because ingest
 *     is on a schedule and a stalled run is worse than a rules-only one.
 *   - the summary counts every row it was given: `rulesSettled` (never needed the model), `filled`, `rejected`,
 *     `failed`, and the rows never sent, by reason. `rulesOnly` is `rowsConsidered - filled`, so a shortfall can
 *     never read as full coverage.
 *   - a key value never reaches the summary, a log line or an error: the pool hands a key to the call and the
 *     counters carry an index only.
 */

import {
  GroqKeyPool,
  GroqKeysCoolingError,
  GroqKeysDeadError,
  GroqKeysMissingError,
  type GroqKeyPoolSnapshot,
} from "../ai/groqKeyPool";

export const INGEST_AI_ENRICHMENT_FLAG = "INGEST_AI_ENRICHMENT_ENABLED";
export const INGEST_AI_DEFAULT_MODEL = "openai/gpt-oss-20b";

/**
 * The categories the deterministic classifier can produce, minus its neutral 'other' fallback: the model may only
 * answer with a value the rest of the app already understands.
 */
export const INGEST_AI_CATEGORIES = [
  "ai",
  "construction-trades",
  "customer-support",
  "data",
  "design",
  "devops",
  "education",
  "engineering",
  "finance",
  "healthcare",
  "hospitality",
  "hr",
  "legal",
  "logistics",
  "marketing",
  "operations",
  "product",
  "qa-testing",
  "retail",
  "sales",
  "writing",
] as const;

export type IngestAiCategory = (typeof INGEST_AI_CATEGORIES)[number];

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MAX_TITLE_CHARS = 200;
const MAX_DESCRIPTION_CHARS = 2_000;
/**
 * The answer is one small JSON object, but gpt-oss-20b is a reasoning model and its thinking comes out of the same
 * budget. At 80 tokens the whole budget went to reasoning: finish_reason "length", content "", and every row came
 * back "unparsable" - a 0% fill rate that looked like a parser bug and was a token ceiling. Low effort keeps the
 * thinking short (8-36 tokens on real rows) and 512 leaves room for the object behind it.
 */
export const MAX_ANSWER_TOKENS = 512;
export const REASONING_EFFORT = "low";

export interface AiClassifiableJob {
  title?: string | null;
  description?: string | null;
  category?: string | null;
}

/** Why a row needs the model. An empty list means the rules already settled it and it is never sent. */
export type AmbiguityReason = "category-missing" | "category-other";

export function ambiguityOf(job: AiClassifiableJob): AmbiguityReason[] {
  const category = (job.category ?? "").trim().toLowerCase();
  if (!category) return ["category-missing"];
  if (category === "other") return ["category-other"];
  return [];
}

export type AiStopReason =
  | "done"
  | "disabled"
  | "cap"
  | "budget"
  | "quota"
  | "no-keys"
  | "dead-keys"
  | "failing";

/** Why an answer was not written. Every one of these leaves the row on its rules category. */
export type AiRejectReason =
  | "unparsable"
  | "no-content"
  | "not-in-list"
  | "weak-evidence"
  | "no-evidence"
  | "empty-answer";

/**
 * A quote is evidence only if it is a phrase, not a word. Three words is the floor the prompt asks for, and the
 * ceiling stops a model from quoting a whole paragraph and calling it proof of everything in it.
 */
export const MIN_EVIDENCE_WORDS = 3;
export const MAX_EVIDENCE_WORDS = 25;

export interface AiEnrichmentSummary {
  enabled: boolean;
  model: string;
  /** Rows handed to the pass, across every call. */
  rowsConsidered: number;
  /** Rows the rules already settled: never sent to the model. */
  rulesSettled: number;
  /** Rows the rules left empty: the only rows that were candidates for the model. */
  ambiguous: number;
  /** Ambiguous rows actually sent. */
  sent: number;
  /** Rows that took a model category. */
  filled: number;
  /** Rows whose answer failed the list or evidence gate. */
  rejected: number;
  /** Rows where the call itself failed. */
  failed: number;
  /** Ambiguous rows never sent, by reason. They keep their rules answer. */
  notSent: { disabled: number; cap: number; budget: number; quota: number; noKeys: number; deadKeys: number; failing: number };
  rejectedBy: Record<AiRejectReason, number>;
  /** rowsConsidered - filled. The number that says how much of the run the model did NOT cover. */
  rulesOnly: number;
  stopReason: AiStopReason;
  pool: GroqKeyPoolSnapshot | null;
}

export interface AiCategoryAssignment {
  index: number;
  category: IngestAiCategory;
  evidence: string;
  reason: AmbiguityReason;
}

export interface AiEnrichmentOptions {
  enabled: boolean;
  /** Required when enabled. Built once per run from GROQ_API_KEYS / GROQ_API_KEY. */
  pool?: GroqKeyPool | null;
  model?: string;
  /** Ambiguous rows this run may send. Default 200. */
  maxRows?: number;
  /** Wall-clock budget for the whole pass, across every enrich() call. Default 120s. */
  budgetMs?: number;
  /** Per-call timeout. Default 15s. */
  perCallTimeoutMs?: number;
  /** Stop after this many consecutive call failures. Default 5. */
  maxConsecutiveFailures?: number;
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Called after every answered call with the provider's own token counts. Never carries a key. */
  onCall?: (usage: { promptTokens: number; completionTokens: number }) => void;
}

export interface AiEnrichmentRunner {
  /** Classifies the ambiguous rows of one batch and returns the assignments the caller should apply. */
  enrich(jobs: AiClassifiableJob[]): Promise<AiCategoryAssignment[]>;
  summary(): AiEnrichmentSummary;
}

const emptyRejected = (): Record<AiRejectReason, number> => ({
  unparsable: 0,
  "no-content": 0,
  "not-in-list": 0,
  "weak-evidence": 0,
  "no-evidence": 0,
  "empty-answer": 0,
});

/** Pulls the first JSON object out of a model answer, fences and prose included. */
export function parseJsonLoose(text: string | null | undefined): Record<string, unknown> | null {
  if (!text) return null;
  const cleaned = String(text).replace(/```json/gi, "```").split("```").join("\n");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const normalize = (s: unknown): string =>
  String(s ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The quote must be a phrase and must appear in the posting. No quote, no write. */
export function evidenceInPosting(posting: string, evidence: string): boolean {
  return evidenceVerdict(posting, evidence) === "ok";
}

/**
 * Why a quote does or does not count as evidence.
 *
 * "weak-evidence" exists because a character floor was not enough: three characters let "the" through as proof of
 * a category. A quote has to be a phrase of at least MIN_EVIDENCE_WORDS words, and short enough to be a quote.
 */
export function evidenceVerdict(posting: string, evidence: string): "ok" | "weak-evidence" | "no-evidence" {
  const e = normalize(evidence);
  const words = e.split(" ").filter(Boolean).length;
  if (words < MIN_EVIDENCE_WORDS || words > MAX_EVIDENCE_WORDS) return "weak-evidence";
  return normalize(posting).includes(e) ? "ok" : "no-evidence";
}

export function buildMessages(job: AiClassifiableJob): Array<{ role: "system" | "user"; content: string }> {
  const title = String(job.title ?? "").slice(0, MAX_TITLE_CHARS);
  const description = String(job.description ?? "").slice(0, MAX_DESCRIPTION_CHARS);
  const system = [
    "You label job postings for a job board. Answer with JSON only, no prose.",
    'Schema: {"category":"<slug>","evidence":"<verbatim quote>"}',
    `Allowed slugs: ${INGEST_AI_CATEGORIES.join(", ")}`,
    "Rules:",
    "- Use exactly one slug from the list, or an empty string if the posting does not say enough to decide.",
    '- "evidence" must be a short verbatim substring (3-25 words) copied from the posting that decides the label.',
    "- Never infer a category from the company name or from what the company usually hires.",
    "- An empty answer is always better than a guess.",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `Title: ${title}\n\nPosting:\n${description}` },
  ];
}

/** Turns one model answer into a category, or a rejection reason. Never returns an unlisted slug. */
export function readAnswer(
  raw: string | null | undefined,
  posting: string
): { ok: true; category: IngestAiCategory; evidence: string } | { ok: false; reason: AiRejectReason } {
  // No content at all is a different failure from content we could not read: the first is usually the model's whole
  // budget going to reasoning, the second is a shape the parser missed. Counting them together hid the first for a
  // night, so they get separate buckets.
  if (!raw || !String(raw).trim()) return { ok: false, reason: "no-content" };
  const parsed = parseJsonLoose(raw);
  if (!parsed) return { ok: false, reason: "unparsable" };
  const category = normalize(parsed.category);
  const evidence = String(parsed.evidence ?? "");
  if (!category) return { ok: false, reason: "empty-answer" };
  if (!(INGEST_AI_CATEGORIES as readonly string[]).includes(category)) return { ok: false, reason: "not-in-list" };
  const verdict = evidenceVerdict(posting, evidence);
  if (verdict !== "ok") return { ok: false, reason: verdict };
  return { ok: true, category: category as IngestAiCategory, evidence: evidence.replace(/\s+/g, " ").trim() };
}

export function createAiEnrichmentRunner(options: AiEnrichmentOptions): AiEnrichmentRunner {
  const now = options.now ?? Date.now;
  const fetchImpl = options.fetchImpl ?? fetch;
  const model = options.model || INGEST_AI_DEFAULT_MODEL;
  const maxRows = Math.max(0, options.maxRows ?? 200);
  const budgetMs = Math.max(0, options.budgetMs ?? 120_000);
  const perCallTimeoutMs = Math.max(1_000, options.perCallTimeoutMs ?? 15_000);
  const maxConsecutiveFailures = Math.max(1, options.maxConsecutiveFailures ?? 5);
  const deadline = now() + budgetMs;

  const summary: AiEnrichmentSummary = {
    enabled: Boolean(options.enabled),
    model,
    rowsConsidered: 0,
    rulesSettled: 0,
    ambiguous: 0,
    sent: 0,
    filled: 0,
    rejected: 0,
    failed: 0,
    notSent: { disabled: 0, cap: 0, budget: 0, quota: 0, noKeys: 0, deadKeys: 0, failing: 0 },
    rejectedBy: emptyRejected(),
    rulesOnly: 0,
    stopReason: options.enabled ? "done" : "disabled",
    pool: options.pool ? options.pool.snapshot() : null,
  };

  // Enabled with no pool is a configuration problem worth saying out loud, not a silent "off".
  let stopReason: AiStopReason | null = !options.enabled ? "disabled" : !options.pool ? "no-keys" : null;
  let consecutiveFailures = 0;

  const finish = (): AiEnrichmentSummary => {
    summary.stopReason = stopReason ?? "done";
    summary.rulesOnly = summary.rowsConsidered - summary.filled;
    summary.pool = options.pool ? options.pool.snapshot() : null;
    return { ...summary, notSent: { ...summary.notSent }, rejectedBy: { ...summary.rejectedBy } };
  };

  /** One model call, through the pool, for one row. Throws the pool's typed errors upward. */
  const classify = async (job: AiClassifiableJob): Promise<{ category: IngestAiCategory; evidence: string }> => {
    const pool = options.pool!;
    const posting = `${job.title ?? ""}\n${String(job.description ?? "").slice(0, MAX_DESCRIPTION_CHARS)}`;
    const raw = await pool.run(async (key) => {
      const res = await fetchImpl(GROQ_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: buildMessages(job),
          temperature: 0,
          max_tokens: MAX_ANSWER_TOKENS,
          reasoning_effort: REASONING_EFFORT,
        }),
        signal: AbortSignal.timeout(perCallTimeoutMs),
      });
      if (!res.ok) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const err = Object.assign(new Error(`groq responded ${res.status}`), {
          status: res.status,
          ...(Number.isFinite(retryAfter) && retryAfter > 0 ? { retryAfterMs: retryAfter * 1_000 } : {}),
        });
        throw err;
      }
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      };
      options.onCall?.({
        promptTokens: Number(body.usage?.prompt_tokens ?? 0) || 0,
        completionTokens: Number(body.usage?.completion_tokens ?? 0) || 0,
      });
      return body.choices?.[0]?.message?.content ?? null;
    });
    const read = readAnswer(raw, posting);
    if (!read.ok) throw Object.assign(new Error(`answer rejected: ${read.reason}`), { rejected: read.reason });
    return { category: read.category, evidence: read.evidence };
  };

  return {
    async enrich(jobs: AiClassifiableJob[]): Promise<AiCategoryAssignment[]> {
      const assignments: AiCategoryAssignment[] = [];
      for (let index = 0; index < jobs.length; index++) {
        const job = jobs[index];
        summary.rowsConsidered++;
        const reasons = ambiguityOf(job);
        if (reasons.length === 0) {
          summary.rulesSettled++;
          continue;
        }
        summary.ambiguous++;
        if (stopReason) {
          // Disabled, or an earlier row already stopped the pass: this row keeps its rules answer.
          summary.notSent[notSentKey(stopReason)]++;
          continue;
        }
        if (summary.sent >= maxRows) {
          summary.notSent.cap++;
          stopReason = "cap";
          continue;
        }
        if (now() >= deadline) {
          summary.notSent.budget++;
          stopReason = "budget";
          continue;
        }
        summary.sent++;
        try {
          const { category, evidence } = await classify(job);
          summary.filled++;
          consecutiveFailures = 0;
          assignments.push({ index, category, evidence, reason: reasons[0] });
        } catch (err) {
          if (err instanceof GroqKeysCoolingError) {
            // This row WAS sent: it belongs in `sent`, not in the not-sent count. Only the rows after it are
            // counted as never sent, which is what keeps sent + notSent equal to the ambiguous total.
            stopReason = "quota";
            continue;
          }
          if (err instanceof GroqKeysDeadError) {
            // This row WAS sent: it belongs in `sent`, not in the not-sent count. Only the rows after it are
            // counted as never sent, which is what keeps sent + notSent equal to the ambiguous total.
            stopReason = "dead-keys";
            continue;
          }
          if (err instanceof GroqKeysMissingError) {
            // This row WAS sent: it belongs in `sent`, not in the not-sent count. Only the rows after it are
            // counted as never sent, which is what keeps sent + notSent equal to the ambiguous total.
            stopReason = "no-keys";
            continue;
          }
          const rejected = (err as { rejected?: AiRejectReason }).rejected;
          if (rejected) {
            summary.rejected++;
            summary.rejectedBy[rejected]++;
            // A rejection is the model answering and this code refusing the answer. The call worked, so it must
            // not count toward the stop that exists for a broken provider. Counting it did: five "empty-answer"
            // rows in a row ended a real pass, and empty answers are 37% of the 'other' bucket.
            continue;
          }
          summary.failed++;
          consecutiveFailures++;
          if (consecutiveFailures >= maxConsecutiveFailures) {
            stopReason = "failing";
            continue;
          }
        }
      }
      // A pass that ran to the end of this batch leaves stopReason null: the next batch may still be sent.
      // finish() reports "done" for it without latching, so a later call is not blocked by an earlier success.
      finish();
      return assignments;
    },
    summary: finish,
  };
}

function notSentKey(reason: AiStopReason): keyof AiEnrichmentSummary["notSent"] {
  switch (reason) {
    case "disabled":
      return "disabled";
    case "cap":
      return "cap";
    case "budget":
      return "budget";
    case "quota":
      return "quota";
    case "no-keys":
      return "noKeys";
    case "dead-keys":
      return "deadKeys";
    default:
      return "failing";
  }
}

/**
 * One line a run summary can print, so the rules-only share is never hidden behind a total. Says the number of
 * rows that took a model category, the number that kept the rules answer, and why the pass stopped.
 */
export function describeAiEnrichment(s: AiEnrichmentSummary): string {
  const total = s.rowsConsidered;
  const pct = total > 0 ? Math.round((s.rulesOnly / total) * 100) : 0;
  const head = s.enabled
    ? `AI category enrichment (${s.model}): ${s.filled} of ${total} rows took a model category; ${s.rulesOnly} (${pct}%) kept the rules answer`
    : `AI category enrichment is OFF (${INGEST_AI_ENRICHMENT_FLAG}): all ${total} rows kept the rules answer`;
  const parts = [`rules settled ${s.rulesSettled}`, `ambiguous ${s.ambiguous}`, `sent ${s.sent}`];
  if (s.rejected > 0) parts.push(`rejected ${s.rejected}`);
  if (s.failed > 0) parts.push(`failed ${s.failed}`);
  const notSent = Object.entries(s.notSent)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n}`);
  if (notSent.length > 0) parts.push(`not sent (${notSent.join(", ")})`);
  parts.push(`stop ${s.stopReason}`);
  return `${head}. [${parts.join("; ")}]`;
}
