/**
 * Dry run for ingest-side AI category enrichment: what it would do, what it would cost, and nothing written.
 *
 * What this answers, in order:
 *   1. How many of these rows the rules already settle. Those rows never reach the model - the pass only fills
 *      blanks, so this number is the ceiling on what AI can ever change.
 *   2. How many tokens one row costs, measured on the real prompt this module sends (the description is capped at
 *      2,000 characters, so a 10k-character posting does not cost five times a 2k one).
 *   3. How many rows a day that allows on ONE account's quota. The limits below were read from Groq's own rate
 *      limits page on 12 Dec 2026; they apply per organisation, not per key, which is why more keys do not buy
 *      more rows.
 *   4. When a key is available, the actual fill rate and rejections on this sample. Without a key it says so and
 *      stops there rather than inventing a number.
 *
 * Nothing here writes to the database, and nothing here logs a key: the pool hands a key to the call and the
 * output carries counts only.
 *
 * Usage:
 *   npx tsx scripts/ai-enrichment-dry-run.ts --fixture=/tmp/sample.json
 *   GROQ_API_KEYS=... npx tsx scripts/ai-enrichment-dry-run.ts --fixture=/tmp/sample.json --limit=10
 *   npx tsx scripts/ai-enrichment-dry-run.ts --fixture=/tmp/sample.json --model=openai/gpt-oss-20b --tpd=200000
 *
 * The fixture is a JSON array of {"title","description"} (a "category" is optional: when it is absent the rules
 * classify the title here, exactly as ingest does). Build one from the database with this read-only query, run
 * by whoever holds the service key - this script never opens the database itself:
 *
 *   WITH s AS (
 *     SELECT id, title, company FROM jobs
 *     WHERE is_active AND status = 'active' AND (category IS NULL OR category = 'other')
 *     ORDER BY random() LIMIT 2500
 *   )
 *   SELECT json_agg(json_build_object('title', s.title, 'description', d.description_text, 'company', s.company))
 *   FROM s JOIN job_descriptions d ON d.job_id = s.id
 *   WHERE length(trim(d.description_text)) > 500;
 *
 * Read `job_descriptions.description_text`, never `jobs.description`. Since the descriptions table exists, ingest
 * offloads the posting there and leaves jobs.description empty by design ("offload description; otherwise retain
 * for backward compatibility", scripts/ingest.ts). A fixture built from jobs.description has no postings in it at
 * all - 207,556 of 208,117 'other' rows are empty there - and a run on it measures nothing but empty answers.
 *
 * A sample of postings that the rules already call 'other' is the honest population for this pass, because
 * nothing else is ever sent.
 */
import * as fs from 'fs';
import * as dotenv from 'dotenv';

dotenv.config();

import { getEncoding } from 'js-tiktoken';
import { detectCategory } from './utils/sanitizer';
import { GroqKeyPool } from '../src/lib/ai/groqKeyPool';
import {
  INGEST_AI_DEFAULT_MODEL,
  ambiguityOf,
  buildMessages,
  createAiEnrichmentRunner,
  describeAiEnrichment,
} from '../src/lib/ingest/aiEnrichment';

/**
 * Free-tier limits for openai/gpt-oss-20b, read from https://console.groq.com/docs/rate-limits on 2026-12-12.
 * "Rate limits apply at the organization level, not individual users" - the same page says it, which is why a
 * second key from the same organisation adds resilience, not throughput. Override with flags if the account has
 * been moved to another tier; the numbers in a report must come from the account's own limits page.
 */
const QUOTA = { rpm: 30, rpd: 1_000, tpm: 8_000, tpd: 200_000 };
/** What one classification answer needs at most (max_tokens in the call). */
const COMPLETION_ALLOWANCE = 80;

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true]
  })
);

interface SampleRow {
  title?: string;
  description?: string;
  company?: string;
  category?: string | null;
}

const num = (raw: unknown, fallback: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const percentile = (values: number[], p: number): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return sorted[i];
};

async function main(): Promise<void> {
  const fixturePath = typeof args.fixture === 'string' ? args.fixture : '';
  if (!fixturePath) {
    console.log('No --fixture given. This script reads a JSON array of {"title","description"} rows and never');
    console.log('opens the database. See the header of this file for the read-only query that builds one.');
    return;
  }
  const model = String(args.model || process.env.INGEST_AI_MODEL || INGEST_AI_DEFAULT_MODEL);
  const limit = args.limit ? num(args.limit, 0) : 0;
  const quota = {
    rpm: num(args.rpm, QUOTA.rpm),
    rpd: num(args.rpd, QUOTA.rpd),
    tpm: num(args.tpm, QUOTA.tpm),
    tpd: num(args.tpd, QUOTA.tpd),
  };

  const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as SampleRow[];
  const rows: SampleRow[] = (limit > 0 ? raw.slice(0, limit) : raw).map((r) => ({
    title: r.title || '',
    description: r.description || '',
    company: r.company || '',
    // The same call ingest makes, so the split below is the real one and not an assumption about the fixture.
    category: r.category !== undefined ? r.category : detectCategory(r.title || ''),
  }));

  console.log(`\nAI category enrichment - DRY RUN (nothing is written)`);
  console.log(`Fixture: ${fixturePath} (${rows.length} row(s))`);
  console.log(`Model:   ${model}\n`);

  const encoder = getEncoding('o200k_base');
  const promptTokens = rows.map((r) => encoder.encode(buildMessages(r).map((m) => m.content).join('\n')).length);
  const storedChars = rows.map((r) => (r.description || '').length);

  const settled = rows.filter((r) => ambiguityOf(r).length === 0);
  const ambiguous = rows.filter((r) => ambiguityOf(r).length > 0);
  const settledIndexes = new Set(settled.map((r) => rows.indexOf(r)));
  const ambiguousPrompt = promptTokens.filter((_, i) => !settledIndexes.has(i));
  const perRow = ambiguousPrompt.length
    ? ambiguousPrompt.reduce((a, b) => a + b, 0) / ambiguousPrompt.length + COMPLETION_ALLOWANCE
    : 0;

  console.log('1. Which rows the model would ever see');
  console.log(`   settled by the rules (never sent): ${settled.length}`);
  console.log(`   ambiguous (empty or 'other'):       ${ambiguous.length}`);
  console.log(`   rules answers: ${JSON.stringify(settled.reduce<Record<string, number>>((acc, r) => {
    const c = String(r.category);
    acc[c] = (acc[c] || 0) + 1;
    return acc;
  }, {}))}\n`);

  console.log('2. What one row costs, on the real prompt (description capped at 2,000 chars)');
  console.log(`   stored description:  median ${percentile(storedChars, 50)} chars, p90 ${percentile(storedChars, 90)}, max ${Math.max(...storedChars)}`);
  console.log(`   prompt tokens/row:   median ${percentile(ambiguousPrompt, 50)}, p90 ${percentile(ambiguousPrompt, 90)}, max ${Math.max(0, ...ambiguousPrompt)}`);
  console.log(`   with ${COMPLETION_ALLOWANCE} tokens of completion allowance: ${perRow.toFixed(0)} tokens per ambiguous row\n`);

  console.log(`3. How many rows a day, on ONE account (per organisation, not per key)`);
  console.log(`   limits: RPM ${quota.rpm} | RPD ${quota.rpd} | TPM ${quota.tpm} | TPD ${quota.tpd}`);
  const byTpd = perRow > 0 ? Math.floor(quota.tpd / perRow) : 0;
  const byRpd = quota.rpd;
  const byTpm = perRow > 0 ? Math.floor(quota.tpm / perRow) : 0;
  const perDay = Math.min(byTpd, byRpd);
  console.log(`   by tokens/day: ${byTpd} rows | by requests/day: ${byRpd} rows | by tokens/minute: ${byTpm} rows/minute`);
  console.log(`   binding limit: ${byTpd <= byRpd ? 'tokens per day' : 'requests per day'} -> about ${perDay} ambiguous rows/day\n`);

  const keyPresent = Boolean(process.env.GROQ_API_KEYS?.trim() || process.env.GROQ_API_KEY?.trim());
  if (!keyPresent) {
    console.log('4. Fill rate: NOT MEASURED - no key in this environment.');
    console.log('   Set GROQ_API_KEYS or GROQ_API_KEY to run the sample. The counts above are measured; the fill rate');
    console.log('   needs one live call per ambiguous row and is the one number this dry run cannot invent.\n');
    return;
  }

  const usage = { promptTokens: 0, completionTokens: 0, calls: 0 };
  const runner = createAiEnrichmentRunner({
    enabled: true,
    pool: GroqKeyPool.fromEnv(process.env),
    model,
    maxRows: ambiguous.length,
    budgetMs: num(args['budget-ms'], 300_000),
    onCall: (u) => {
      usage.promptTokens += u.promptTokens;
      usage.completionTokens += u.completionTokens;
      usage.calls++;
    },
  });
  const assignments = await runner.enrich(rows);
  const summary = runner.summary();

  console.log('4. What the model actually did on this sample');
  for (const a of assignments) {
    const row = rows[a.index];
    console.log(`   row ${a.index + 1} ${JSON.stringify(row.title)} -> ${a.category}  (quote: ${JSON.stringify(a.evidence.slice(0, 80))})`);
  }
  const sent = summary.sent;
  console.log(`   fill rate:    ${summary.filled}/${sent} sent (${sent ? Math.round((summary.filled / sent) * 100) : 0}%)`);
  console.log(`   rejections:   ${summary.rejected} ${JSON.stringify(summary.rejectedBy)}`);
  console.log(`   call failures: ${summary.failed}`);
  console.log(`   tokens:       ${usage.promptTokens} in + ${usage.completionTokens} out over ${usage.calls} call(s)`);
  if (usage.calls > 0) {
    console.log(`   measured:     ${((usage.promptTokens + usage.completionTokens) / usage.calls).toFixed(0)} tokens per answered row`);
  }
  console.log(`\n   ${describeAiEnrichment(summary)}\n`);
}

main().catch((err) => {
  console.error(`dry run failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
