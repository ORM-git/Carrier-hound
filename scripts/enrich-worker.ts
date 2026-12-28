/**
 * The enrichment worker: claim queued jobs, get the posting text, ask the model, validate, write only what passed.
 *
 * Runs on a GitHub Actions cron every 30 minutes. Queue state lives in the database (sql/extraction_queue.sql), so a
 * run that stops resumes: claim with a lease, and an expired lease returns the row to pending rather than losing it.
 *
 * Columns are the live ones, read from the database on 22 Dec 2026, not assumed:
 *   job_enrichment_queue - job_id, body_text, missing_count, first_seen_at, plus the claim columns this lane added:
 *                          state, priority, attempts, claimed_at, claimed_by, last_error, reason, updated_at
 *   job_enrichment       - job_id, field_group, body_hash, prompt_version, model, status, output, evidence, rejected,
 *                          tokens_in, tokens_out, cost_usd, run_id; unique (job_id, field_group)
 *
 * Rules it enforces, in order:
 * 1. Text first: the queue's body_text, else the stored body, else fetch the posting page once and strip it.
 * 2. Health-check the model service BEFORE claiming, so a sleeping or broken Space does not burn a batch.
 * 3. Validate against job-extraction-v1. A payload that fails writes no output: the issues go to `rejected`, the row
 *    is `failed`, and the codes are counted. A null that is counted beats a guess that looks like data.
 * 4. Write the extraction and its evidence to job_enrichment, never to the job row.
 *
 * Run: npx tsx scripts/enrich-worker.ts
 *
 * Exit codes, so a green run means what it says:
 *   0  ran to the end of its batch
 *   1  fatal, anything unhandled
 *   2  the provider guard refused before a single row was claimed
 *   3  the queue could not be read or claimed from (see outcome 'claim_unavailable')
 *   4  the provider refused mid-batch; the run is incomplete and must not read as success
 */
import { createClient } from '@supabase/supabase-js';
import { jobDescriptionText } from '../src/lib/jobs/descriptionText';
import { EXTRACTION_CONTRACT_VERSION, SUMMARY_MIN_CHARS, locateMissingEvidence, trimTruncatedItems, validateExtraction, type Issue } from '../src/lib/jobs/extraction/contract';
import { trimSummaryInPayload } from '../src/lib/jobs/extraction/summary';
import { describeInput, type InputProvenance } from '../src/lib/jobs/extraction/input';
import { TokenPacer, sleep } from '../src/lib/jobs/extraction/pace';
import { assertProviderHealthy, readProviderConfig } from '../src/lib/jobs/extraction/provider';
import { classifyModelError, extractViaGroq, extractViaSpace, type ModelResponse } from '../src/lib/jobs/extraction/transport';

const LIMIT = Number(process.env.WORKER_LIMIT || '25');
// Run ids carry who wrote the row. The bench lane writes `bench-*`, so a row's origin is readable from the column
// rather than inferred from the model name, which stops distinguishing the two the day the worker runs the same model.
const WORKER_ID = `worker-${process.env.WORKER_ID || Date.now()}`;
// Our own field group: the 'job_core' queue in job_enrichment_queue is a different pass, and staying out of it means
// neither pass can starve the other.
const FIELD_GROUP = `job-${EXTRACTION_CONTRACT_VERSION}`;
const MIN_BODY_CHARS = 600;
const PAGE_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

/**
 * The model is a slot with two transports behind one interface:
 *   space - EXTRACT_URL points at the server in space/, on a Lightning Studio (space/studio-start.sh) or a Docker
 *           Space, which runs the model and serves the contract directly.
 *   groq  - GROQ_API_KEYS and GROQ_MODEL, for when no Space is available. Same prompt, same contract, same validator.
 * Both are health-checked before a batch is claimed, so a dead provider never costs rows.
 */
const PROVIDER = (process.env.EXTRACT_PROVIDER || 'space').toLowerCase();
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';
/**
 * The free tier is a budget, not an outage: 8,000 tokens a minute per key, about 1,596 tokens a row, so roughly ten
 * rows a minute across two keys. The worker spends against that budget before each call instead of firing the batch
 * and collecting 429s (23 Dec: 25 claimed, 4 written, every key refused inside the first minute).
 */
const GROQ_TOKENS_PER_MINUTE = Number(process.env.GROQ_TOKENS_PER_MINUTE || '8000');
const GROQ_TOKENS_PER_ROW = Number(process.env.GROQ_TOKENS_PER_ROW || '1600');
/** Minutes of model calls a run plans for; the workflow's own timeout is 25, so the claim leaves room to finish. */
const RUN_BUDGET_MINUTES = Number(process.env.WORKER_BUDGET_MINUTES || '20');

/**
 * Built on first use, after the provider guard has run. Constructing it at import time meant a missing Supabase
 * variable crashed the process before the guard could say "the model is down", which is the more useful message and
 * the one that must arrive before anything is claimed.
 */
// Untyped on purpose: the repo has no generated Database types, so a typed client makes every .from() and .rpc()
// resolve to never/undefined and buries real errors under noise. The ratchet counts what it counts.
let client: any = null;
function db(): any {
  if (!client) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing');
    }
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  }
  return client;
}

interface QueueRow { job_id: string; body_text: string | null; attempts: number }
/** Where the text came from, before it is labelled with what that means for truncation. */
type TextOrigin = 'queue' | 'stored' | 'page';
interface ResolvedText { text: string; origin: TextOrigin; provenance: InputProvenance }

const counts = {
  claimed: 0, written: 0, rejected: 0, skipped_no_text: 0, failed_fetch: 0, failed_model: 0,
  provider_stopped: 0, released: 0,
  // Counted, not just prevented: if honest summaries still land under the floor after it moved to 80, the prompt is
  // asking for the wrong shape and the number is the evidence for that.
  summary_below_floor: 0,
  issues_by_code: {} as Record<string, number>,
};

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function assertModelHealthy(): Promise<void> {
  // The guard lives in a dependency-free module so a cell can hold it: see scripts/test-extraction-contract.ts.
  await assertProviderHealthy(readProviderConfig(), batchLimit());
}

/**
 * Candidates come from the existing view (jobs with empty fields and a body of 200+ chars, most-missing first), minus
 * anything this pass already holds. Each row is then claimed one at a time with an atomic increment, so two
 * overlapping runs cannot both take it.
 */
/**
 * A claim that could not be read is not an empty queue.
 *
 * Measured 22 Dec: the candidate query is a parallel sequential scan over 763k jobs rows with a 17.9 MB disk sort,
 * 14.0 seconds, because `missing_count` is a computed expression no index can serve. When that times out, a worker that
 * reports "claimed 0" says exactly what an empty queue says, and the difference is the whole story: one means there is
 * nothing to do, the other means the run never found out. So a claim failure throws its own type, carries how long it
 * waited, and the run ends with its own outcome word and its own exit code.
 */
class ClaimUnavailable extends Error {
  constructor(message: string, readonly elapsedMs: number) {
    super(message);
    this.name = 'ClaimUnavailable';
  }
}

const CLAIM_TIMEOUT_MS = Number(process.env.CLAIM_TIMEOUT_MS || '90000');

async function claimBatch(limit: number): Promise<QueueRow[]> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ClaimUnavailable(`queue read exceeded ${CLAIM_TIMEOUT_MS}ms`, Date.now() - started)), CLAIM_TIMEOUT_MS);
  });
  try {
    return await Promise.race([claimBatchInner(limit, started), timeout]);
  } catch (err) {
    if (err instanceof ClaimUnavailable) throw err;
    throw new ClaimUnavailable((err as Error).message, Date.now() - started);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function claimBatchInner(limit: number, started: number): Promise<QueueRow[]> {
  /**
   * Candidates come from candidate_extraction_rows(field_group, n), not from job_enrichment_queue.
   *
   * The view joins job_enrichment on field_group = 'job_core', and this pass writes job-extraction-v1, so for every row
   * this pass owns the join found nothing: finished and exhausted rows stayed eligible, the claim RPC refused them, and
   * a run could spend its whole window claiming zero and reporting "claimed 0" - indistinguishable from an empty queue.
   * The function is the same join with the field group as a parameter.
   *
   * The view read is kept as a fallback for a database where the function is not deployed yet, and says so when it is
   * used, because the fallback over-offers rows and that must not look like normal operation.
   */
  let data: { job_id: string; body_text: string | null }[] | null = null;
  let error: { message: string } | null = null;
  const viaFunction = await db().rpc('candidate_extraction_rows', { p_field_group: FIELD_GROUP, p_limit: limit * 4 });
  if (!viaFunction.error) {
    data = (viaFunction.data ?? []) as { job_id: string; body_text: string | null }[];
  } else if (/candidate_extraction_rows/.test(viaFunction.error.message) || viaFunction.error.code === 'PGRST202') {
    console.warn('[worker] candidate_extraction_rows is not deployed; falling back to job_enrichment_queue, which over-offers rows this pass has finished');
    const fallback = await db()
      .from('job_enrichment_queue')
      .select('job_id, body_text, missing_count')
      .order('missing_count', { ascending: false })
      .order('first_seen_at', { ascending: true })
      .limit(limit * 4);
    data = (fallback.data ?? []) as { job_id: string; body_text: string | null }[];
    error = fallback.error;
  } else {
    error = viaFunction.error;
  }
  if (error) throw new ClaimUnavailable(`queue read failed after ${Date.now() - started}ms: ${error.message}`, Date.now() - started);

  const candidates = data ?? [];
  const claimed: QueueRow[] = [];
  for (const candidate of candidates) {
    if (claimed.length >= limit) break;
    const { data: owned, error: claimError } = await db().rpc('claim_extraction_row', {
      p_job_id: candidate.job_id, p_field_group: FIELD_GROUP, p_worker: WORKER_ID, p_max_attempts: MAX_ATTEMPTS,
    });
    if (claimError) throw new ClaimUnavailable(`claim failed for ${candidate.job_id} after ${Date.now() - started}ms: ${claimError.message}`, Date.now() - started);
    if (owned && owned.length) {
      claimed.push({ job_id: candidate.job_id, body_text: candidate.body_text, attempts: Number(owned[0].attempts ?? 1) });
    }
  }
  return claimed;
}

/**
 * The one place a body becomes the text the model reads AND the validator checks against. Stored bodies carry raw HTML
 * (36% of them on the 500-row sample), and a model reading `<li>An<span style="...">alyze` quotes the rendered
 * sentence "Analyze requirements" - correct to a reader, absent to a string match. Normalising in two places would let
 * the two drift, and this class of failure then looks like the model inventing a quote. Found on job 00013629.
 */
function normalizeBody(raw: string): string {
  return jobDescriptionText(raw, true);
}

/**
 * The stored body is the only text the database can offer, and cleanAndTruncateDescription cut it at 4,000 characters.
 * So the origin of the text decides whether the row is labelled truncated, and the label travels with the row: a fill
 * number that mixes cut and uncut inputs is not a number anybody can act on.
 */
async function resolveText(row: QueueRow): Promise<ResolvedText> {
  const label = (text: string, origin: TextOrigin, rawStored?: string | null): ResolvedText => ({
    text,
    origin,
    provenance: describeInput(text, origin === 'page' ? 'refetched_page' : 'stored_text', rawStored),
  });

  if (row.body_text && row.body_text.length >= MIN_BODY_CHARS) return label(normalizeBody(row.body_text), 'queue', row.body_text);
  const { data } = await db().from('job_descriptions').select('description_text').eq('job_id', row.job_id).maybeSingle();
  const rawStored = (data?.description_text as string | null) ?? '';
  const stored = normalizeBody(rawStored);
  if (stored.length >= MIN_BODY_CHARS) return label(stored, 'stored', rawStored);

  const { data: job } = await db().from('jobs').select('apply_url').eq('id', row.job_id).maybeSingle();
  const url = (job?.apply_url as string | null) ?? null;
  if (!url) return label('', 'page');
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'careerhound-enrich-worker/1.0 (+https://careermonke.com)' },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return label('', 'page');
    return label(normalizeBody(await res.text()), 'page');
  } catch {
    return label('', 'page');
  }
}

function groqKeys(): string[] {
  return (process.env.GROQ_API_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
}

/**
 * Built on first use, after the provider guard has run, for the same reason the database client is: a missing key must
 * reach the guard's message, not crash the import.
 */
let groqPacer: TokenPacer | null = null;
function pacer(): TokenPacer {
  if (!groqPacer) {
    groqPacer = new TokenPacer({
      keys: groqKeys(),
      tokensPerRow: GROQ_TOKENS_PER_ROW,
      perKeyWindowTokens: GROQ_TOKENS_PER_MINUTE,
    });
  }
  return groqPacer;
}

/**
 * How many rows this run can afford to claim. Claiming more than the budget can write is not free: 23 Dec claimed 25,
 * wrote 4, and released 21 rows that had to be re-queued, which costs a claim and a page fetch each time.
 */
function batchLimit(): number {
  // No keys means the guard has a message to give; keep the number it was told about rather than shrinking it to one.
  if (PROVIDER !== 'groq' || groqKeys().length === 0) return LIMIT;
  return Math.min(LIMIT, pacer().batchCap(RUN_BUDGET_MINUTES));
}

/**
 * The transports live in src/lib/jobs/extraction/transport.ts, with no Supabase import, so a harness can run a real
 * row end to end without a database client. Same prompt, same numbered lines, same contract on both.
 */
async function callModel(text: string): Promise<ModelResponse> {
  if (PROVIDER === 'groq') {
    const paced = pacer();
    const { key, waitMs, fallbacks } = paced.next();
    // Wait for room in the budget rather than spending a request to discover the limit.
    if (waitMs > 0) await sleep(waitMs);
    try {
      const response = await extractViaGroq(text, { keys: [key, ...fallbacks], model: GROQ_MODEL });
      paced.record(response.key ?? key, (response.usage?.prompt_tokens ?? 0) + (response.usage?.completion_tokens ?? 0));
      return response;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // The provider's count is the one that decides: a key that refuses is spent for its window, whatever the
      // arithmetic believed, so the next row waits instead of walking into the same wall.
      if (classifyModelError(message) === 'provider') paced.noteRefusal(key, 60_000);
      throw err;
    }
  }
  const base = (process.env.EXTRACT_URL || '').replace(/\/$/, '');
  return extractViaSpace(text, { baseUrl: base, authToken: process.env.EXTRACT_AUTH_TOKEN ?? null });
}

/**
 * Hands back the attempt the claim took, so a provider outage costs a row nothing. Additive function, see
 * sql/extraction_queue.sql. Falls back to leaving the row pending if the function is not deployed yet.
 */
async function releaseAttempt(jobId: string, reason: string): Promise<void> {
  const { error } = await db().rpc('release_extraction_attempt', {
    p_job_id: jobId, p_field_group: FIELD_GROUP, p_error: reason,
  });
  if (error) {
    console.warn(`[worker] release failed for ${jobId}: ${error.message}; leaving it pending`);
    await markState(jobId, 'pending', reason);
  }
}

/** The queue is a view, so a row's state lives in job_enrichment, not in the queue. */
async function markState(jobId: string, status: 'pending' | 'failed' | 'skipped' | 'ok', error?: string): Promise<void> {
  await db().from('job_enrichment')
    .update({ status, last_error: error ?? null, updated_at: new Date().toISOString() })
    .eq('job_id', jobId)
    .eq('field_group', FIELD_GROUP);
}

async function record(
  row: QueueRow,
  fields: {
    status: 'done' | 'failed';
    bodyHash: string;
    output: unknown | null;
    evidence: Record<string, unknown>;
    rejected: Issue[] | null;
    model: string;
    tokensIn: number;
    tokensOut: number;
  },
): Promise<void> {
  const { error } = await db().from('job_enrichment').upsert(
    {
      job_id: row.job_id,
      field_group: FIELD_GROUP,
      body_hash: fields.bodyHash,
      prompt_version: FIELD_GROUP,
      model: fields.model,
      status: fields.status === 'done' ? 'ok' : 'failed',
      attempts: row.attempts,
      last_error: fields.rejected ? fields.rejected.map((i) => `${i.path}:${i.code}`).join(', ').slice(0, 1000) : null,
      output: fields.output,
      evidence: fields.evidence,
      rejected: fields.rejected,
      tokens_in: fields.tokensIn,
      tokens_out: fields.tokensOut,
      run_id: WORKER_ID,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'job_id,field_group' },
  );
  if (error) throw new Error(`job_enrichment write failed: ${error.message}`);
}

async function main(): Promise<void> {
  // Before claiming anything: a dead model must not consume a batch.
  try {
    await assertModelHealthy();
  } catch (err) {
    console.error(`[worker] ${(err as Error).message}; stopping without claiming.`);
    process.exit(2);
  }

  let batch: QueueRow[];
  try {
    batch = await claimBatch(batchLimit());
  } catch (err) {
    const e = err as ClaimUnavailable;
    // Its own word and its own exit code: "claim_unavailable" is not "nothing to do".
    console.error(`[worker] claim_unavailable after ${e.elapsedMs}ms: ${e.message}`);
    console.log(JSON.stringify({ worker: WORKER_ID, contract: EXTRACTION_CONTRACT_VERSION, outcome: 'claim_unavailable', elapsed_ms: e.elapsedMs, error: e.message }, null, 1));
    process.exit(3);
  }
  counts.claimed = batch.length;
  console.log(`[worker] claimed ${batch.length} rows as ${WORKER_ID} (outcome: ran)`);

  let providerStopped = false;
  const processed = new Set<string>();

  for (const row of batch) {
    if (providerStopped) break;
    const { text, origin, provenance } = await resolveText(row);
    processed.add(row.job_id);
    if (text.length < MIN_BODY_CHARS) {
      counts.skipped_no_text++;
      await markState(row.job_id, 'skipped', 'no text: queue body, stored body and page all short');
      continue;
    }
    const bodyHash = await sha256(text);

    let response: ModelResponse;
    try {
      response = await callModel(text);
    } catch (err) {
      const message = (err as Error).message;
      // The provider's problem is not this row's problem. A quota outage or a 5xx must cost the row nothing: the
      // attempt the claim took is handed back, the row stays pending, and the run stops rather than spending the rest
      // of the batch against a service that is refusing. Otherwise a ten-minute outage quietly pushes every row it
      // touched towards its attempt ceiling and they never get claimed again.
      if (classifyModelError(message) === 'provider') {
        providerStopped = true;
        counts.provider_stopped = (counts.provider_stopped ?? 0) + 1;
        await releaseAttempt(row.job_id, `provider: ${message}`.slice(0, 400));
        break;
      }
      // The row's own failure: a malformed object, an answer that is not JSON. Bounded, then left alone.
      counts.failed_model++;
      const retryable = row.attempts < MAX_ATTEMPTS;
      await markState(row.job_id, retryable ? 'pending' : 'failed', `model: ${message}`.slice(0, 400));
      continue;
    }

    // A claim that arrived without a quote gets its evidence located in the text the model read, first occurrence
    // only. Measured on the pilot: 340 of 1,530 claims came back quote-less and 337 of those names are in the posting,
    // so rejecting them threw away grounded skills for a formatting failure. What is not in the posting still fails.
    const located = locateMissingEvidence(response.extraction as never, text);
    // A cut body's last line ends mid-word and the model copies it faithfully; trim the partial word, keep the item.
    const trimmed = trimTruncatedItems(located.payload, provenance.truncated);
    // The ceiling is held in code, not in the prompt: every model tested ignored a character count written into the
    // prompt. Trimmed here, before the gate, because a repair that runs after validation can never fire on the rows
    // that need it.
    const summarised = trimSummaryInPayload(trimmed.payload);
    const result = validateExtraction(summarised.payload, text);
    const modelName = `${response.model?.repo ?? 'unknown'}/${response.model?.file ?? ''}`;
    const tokensIn = response.usage?.prompt_tokens ?? 0;
    const tokensOut = response.usage?.completion_tokens ?? 0;

    if (!result.ok) {
      counts.rejected++;
      const summaryText = (summarised.payload as { summary?: unknown } | null)?.summary;
      if (typeof summaryText === 'string' && summaryText.trim().length < SUMMARY_MIN_CHARS) counts.summary_below_floor++;
      for (const issue of result.issues) counts.issues_by_code[issue.code] = (counts.issues_by_code[issue.code] ?? 0) + 1;
      await record(row, {
        status: 'failed', bodyHash, output: null,
        evidence: { source: origin, ...provenance, dropped_unevidenced: response.dropped_unevidenced, located: located.located, trimmed_items: trimmed.trimmed, fitted_items: trimmed.fitted, summary_trimmed: summarised.trimmed, unlocatable: located.notFound.slice(0, 20) },
        rejected: result.issues, model: modelName, tokensIn, tokensOut,
      });
      await markState(row.job_id, 'failed', 'contract: see job_enrichment.rejected');
      continue;
    }

    await record(row, {
      status: 'done', bodyHash, output: result.value,
      evidence: { source: origin, ...provenance, dropped_unevidenced: response.dropped_unevidenced, located: located.located, trimmed_items: trimmed.trimmed, fitted_items: trimmed.fitted, summary_trimmed: summarised.trimmed, unlocatable: located.notFound.slice(0, 20) },
      rejected: null, model: modelName, tokensIn, tokensOut,
    });
    await markState(row.job_id, 'ok');
    counts.written++;
    // Promotion: the accepted fields move into the columns a reader is served, in the same step that records the row,
    // so an accepted extraction cannot sit unread - 59 did, from 23-24 Dec, because nothing promoted them. The
    // function promotes only into an empty target and records a conflict otherwise, so a re-run cannot flip a value
    // under a reader. A promotion failure is logged rather than failing the row: the extraction is already durable
    // and a promotion can be re-run by (job_id, field_group).
    {
      const { error: promoteError } = await db().rpc('promote_extraction', {
        p_job_id: row.job_id, p_field_group: FIELD_GROUP,
      });
      if (promoteError) console.warn(`[worker] promote_extraction failed for ${row.job_id}: ${promoteError.message}`);
    }
  }

  // Anything claimed but never reached goes back to pending, so the next run picks it up instead of it ageing out.
  for (const row of batch) {
    if (processed.has(row.job_id)) continue;
    await markState(row.job_id, 'pending', 'released: run stopped early');
    counts.released = (counts.released ?? 0) + 1;
  }

  if (providerStopped) console.error('[worker] stopped early on a provider refusal; the row was released unspent and the remaining rows are pending.');
  // A refusal is not a success. This used to return normally, so a batch cut short by a dead or refusing provider
  // finished green and the cron alert never fired: an alert that reports success when the provider refused is worse
  // than no alert, because it says the lane is healthy while nothing is being extracted.
  console.log(JSON.stringify({
    worker: WORKER_ID, contract: EXTRACTION_CONTRACT_VERSION,
    outcome: providerStopped ? 'provider_refused' : 'ran', ...counts,
  }, null, 1));
  if (providerStopped) process.exit(4);
}

main().catch((err) => {
  console.error('[worker] fatal', err);
  process.exit(1);
});
