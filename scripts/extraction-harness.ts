/**
 * Model harness for the extraction contract.
 *
 * The question this answers is narrow and comparative: given the SAME rows, how often does a model return something the
 * contract accepts, and how often does its output fail because a value's quote is not in the posting. It is not a
 * quality benchmark and it does not measure invention - quote-compliance is a LOWER BOUND on invention, because a value
 * that appears in the text can still be wrong ("Excel" in "we do not use Excel" passes). Report it as a proxy.
 *
 * One row per line of the result file, plus a summary block, so two models are compared with a diff rather than by
 * re-running anything:
 *
 *   npx tsx scripts/extraction-harness.ts --model openai/gpt-oss-20b --rows 50 --out /tmp/harness-20b.json
 *   npx tsx scripts/extraction-harness.ts --model llama-3.1-8b-instant --rows 50 --out /tmp/harness-8b.json
 *
 * The same rows are chosen every time: ordered by job id, so two runs see the same postings even on different days.
 *
 * --provider space ignores --model: the server in space/ owns the model, and the point of that path is that the model
 * runs locally with no quota at all. Keep --model on the groq runs, where it is what is being compared.
 * Rows are read through the same transport, the same normalisation and the same validator the worker uses - if this
 * script accepts something the worker would reject, the comparison is worthless.
 */
import { writeFileSync } from 'node:fs';
import { jobDescriptionText } from '../src/lib/jobs/descriptionText';
import {
  locateMissingEvidence,
  trimTruncatedItems,
  validateExtraction,
  type Issue,
} from '../src/lib/jobs/extraction/contract';
import { trimSummaryInPayload } from '../src/lib/jobs/extraction/summary';
import { extractViaGroq, extractViaSpace } from '../src/lib/jobs/extraction/transport';

interface RowResult {
  job_id: string;
  title: string;
  body_chars: number;
  parsed: boolean;
  accepted: boolean;
  issue_codes: string[];
  issues: Issue[];
  quote_less_claims: number;
  seconds: number;
  tokens_in: number;
  tokens_out: number;
  error?: string;
  /** Not a model failure: the row had too little text to extract. Excluded from the error count. */
  skipped?: boolean;
}

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${name}`);
}

const PROVIDER = arg('provider', 'groq') as 'groq' | 'space';
// --model is what a groq run compares. A space run does not need it: the server owns the model, so requiring it would be
// a required flag that changes nothing, and the first run after a free path appears has to be one command, not two.
const MODEL = process.argv.includes('--model') ? arg('model') : PROVIDER === 'space' ? 'space' : (() => {
  throw new Error('--model is required for --provider groq');
})();
const ROWS = Number(arg('rows', '50'));
const OUT = arg('out', `/tmp/extraction-harness-${MODEL.replace(/[^a-z0-9]+/gi, '-')}.json`);
const BASE = process.env.SUPABASE_URL ?? '';
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY ?? '';

if (!BASE || !KEY) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');
if (!Number.isFinite(ROWS) || ROWS <= 0) throw new Error('--rows must be a positive number');

const groqKeys = (process.env.GROQ_API_KEYS ?? process.env.GROQ_API_KEY ?? '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);
if (PROVIDER === 'groq' && groqKeys.length === 0) throw new Error('GROQ_API_KEYS is required for --provider groq');

async function fetchRows(n: number) {
  const url = `${BASE}/rest/v1/jobs?select=id,title,description&is_active=eq.true&description=not.is.null&order=id.asc&limit=${n}`;
  const res = await fetch(url, { headers: { apikey: KEY, Authorization: `Bearer ${KEY}` } });
  if (!res.ok) throw new Error(`row fetch failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as { id: string; title: string; description: string }[];
}

async function main() {
  const rows = await fetchRows(ROWS);
  const results: RowResult[] = [];
  const started = Date.now();

  for (const row of rows) {
    const text = jobDescriptionText(row.description, true);
    const base: RowResult = {
      job_id: row.id,
      title: row.title,
      body_chars: text.length,
      parsed: false,
      accepted: false,
      issue_codes: [],
      issues: [],
      quote_less_claims: 0,
      seconds: 0,
      tokens_in: 0,
      tokens_out: 0,
    };
    if (text.length < 200) {
      results.push({ ...base, error: 'body too short to extract', skipped: true });
      continue;
    }
    try {
      const response =
        PROVIDER === 'groq'
          ? await extractViaGroq(text, { keys: groqKeys, model: MODEL })
          : await extractViaSpace(text, {
              baseUrl: process.env.EXTRACT_URL ?? 'http://127.0.0.1:8080',
              // A tunnel (Kaggle, Colab, any box with a public URL) should set EXTRACT_AUTH_TOKEN and the server's
              // EXTRACT_AUTH_TOKEN to the same value. Unset on both sides is the local default and stays tokenless.
              authToken: process.env.EXTRACT_AUTH_TOKEN ?? null,
            });
      base.parsed = true;
      base.seconds = response.seconds;
      base.tokens_in = response.usage?.prompt_tokens ?? 0;
      base.tokens_out = response.usage?.completion_tokens ?? 0;
      base.quote_less_claims = response.dropped_unevidenced ?? 0;
      // Exactly the worker's pipeline, in the worker's order: locate evidence, trim truncated items, trim the summary
      // before the gate, then validate.
      const located = locateMissingEvidence(response.extraction as never, text);
      const trimmed = trimTruncatedItems(located.payload, false);
      const summarised = trimSummaryInPayload(trimmed.payload);
      const verdict = validateExtraction(summarised.payload, text);
      base.accepted = verdict.ok;
      if (!verdict.ok) {
        base.issues = verdict.issues;
        base.issue_codes = Array.from(new Set(verdict.issues.map((i) => i.code)));
      }
    } catch (err) {
      base.error = (err as Error).message.slice(0, 300);
    }
    results.push(base);
    process.stderr.write(`${results.length}/${rows.length} ${base.accepted ? 'ok' : base.error ? 'error' : 'rejected'}\n`);
  }

  const skipped = results.filter((r) => r.skipped).length;
  const attempted = results.length - skipped;
  const codeHistogram: Record<string, number> = {};
  for (const r of results) for (const c of r.issue_codes) codeHistogram[c] = (codeHistogram[c] ?? 0) + 1;

  const summary = {
    model: MODEL,
    provider: PROVIDER,
    rows_requested: ROWS,
    rows_returned: rows.length,
    rows_attempted: attempted,
    parsed: results.filter((r) => r.parsed).length,
    accepted: results.filter((r) => r.accepted).length,
    // Both rates are over rows ATTEMPTED, not rows requested: a model that errors is not a model that rejects, and a
    // row too short to extract is neither.
    valid_json_rate: attempted ? Number((results.filter((r) => r.parsed).length / attempted).toFixed(3)) : 0,
    accepted_rate: attempted ? Number((results.filter((r) => r.accepted).length / attempted).toFixed(3)) : 0,
    skipped,
    errors: results.filter((r) => r.error && !r.skipped).length,
    issue_codes: codeHistogram,
    quote_less_claims_total: results.reduce((n, r) => n + r.quote_less_claims, 0),
    tokens_in_total: results.reduce((n, r) => n + r.tokens_in, 0),
    tokens_out_total: results.reduce((n, r) => n + r.tokens_out, 0),
    wall_seconds: Math.round((Date.now() - started) / 1000),
    generated_at: new Date().toISOString(),
    note: 'accepted_rate is the quote-compliance proxy for invention, a LOWER BOUND. It is not an invention rate.',
  };

  writeFileSync(OUT, JSON.stringify({ summary, results }, null, 2));
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((err) => {
  process.stderr.write(`harness failed: ${(err as Error).message}\n`);
  process.exit(1);
});
