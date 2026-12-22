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
 */
import { createClient } from '@supabase/supabase-js';
import { jobDescriptionText } from '../src/lib/jobs/descriptionText';
import { EXTRACTION_CONTRACT_VERSION, validateExtraction, type Issue } from '../src/lib/jobs/extraction/contract';
import { SYSTEM_PROMPT } from '../src/lib/jobs/extraction/prompt';

const LIMIT = Number(process.env.WORKER_LIMIT || '25');
const WORKER_ID = process.env.WORKER_ID || `local-${Date.now()}`;
// Our own field group: the 'job_core' queue in job_enrichment_queue is a different pass, and staying out of it means
// neither pass can starve the other.
const FIELD_GROUP = `job-${EXTRACTION_CONTRACT_VERSION}`;
const MIN_BODY_CHARS = 600;
const PAGE_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 3;

/**
 * The model is a slot with two transports behind one interface:
 *   space - EXTRACT_URL points at the Docker Space (space/), which serves the contract directly.
 *   groq  - GROQ_API_KEYS and GROQ_MODEL, for when no Space is available. Same prompt, same contract, same validator.
 * Both are health-checked before a batch is claimed, so a dead provider never costs rows.
 */
const PROVIDER = (process.env.EXTRACT_PROVIDER || 'space').toLowerCase();
const GROQ_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-20b';

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false },
});

interface QueueRow { job_id: string; body_text: string | null; attempts: number }
interface SpaceResponse {
  extraction: unknown;
  dropped_unevidenced: number;
  seconds: number;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  model?: { repo?: string; file?: string };
}

const counts = {
  claimed: 0, written: 0, rejected: 0, skipped_no_text: 0, failed_fetch: 0, failed_model: 0,
  rate_limited: 0, released: 0,
  issues_by_code: {} as Record<string, number>,
};

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function assertModelHealthy(): Promise<void> {
  if (PROVIDER === 'groq') {
    const key = groqKeys()[0];
    if (!key) throw new Error('GROQ_API_KEYS is not set');
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    }).catch(() => null);
    if (!res?.ok) throw new Error(`groq models probe failed (${res ? res.status : 'no response'})`);
    const body = (await res.json()) as { data?: { id: string }[] };
    const ids = (body.data ?? []).map((m) => m.id);
    if (!ids.includes(GROQ_MODEL)) throw new Error(`groq does not serve ${GROQ_MODEL}; it serves ${ids.slice(0, 6).join(', ')}`);

    // Quota, before a single row is claimed. Groq's free tier is per model and, on this account, 100 requests a DAY
    // for every chat model - measured 22 Dec from these headers. A probe that is refused costs nothing, so this is
    // cheap insurance against a run that claims a batch and then spends it on 429s.
    const probe = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: GROQ_MODEL, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1 }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    const remaining = Number(probe?.headers.get('x-ratelimit-remaining-requests') ?? Number.NaN);
    const limit = Number(probe?.headers.get('x-ratelimit-limit-requests') ?? Number.NaN);
    if (Number.isFinite(remaining) && remaining < LIMIT) {
      throw new Error(
        `quota: ${remaining} of ${Number.isFinite(limit) ? limit : '?'} requests left today for ${GROQ_MODEL}, batch is ${LIMIT}. ` +
        'Refusing to claim; a clean refusal beats a batch spent on 429s.',
      );
    }
    return;
  }
  const base = (process.env.EXTRACT_URL || '').replace(/\/$/, '');
  if (!base) throw new Error('EXTRACT_URL is not set');
  const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res?.ok) throw new Error(`model service unhealthy (${res ? res.status : 'no response'})`);
  const body = (await res.json().catch(() => ({}))) as { model_loaded?: boolean; contract_version?: string };
  if (body.contract_version && body.contract_version !== EXTRACTION_CONTRACT_VERSION) {
    throw new Error(`model service serves ${body.contract_version}, worker expects ${EXTRACTION_CONTRACT_VERSION}`);
  }
}

/**
 * Candidates come from the existing view (jobs with empty fields and a body of 200+ chars, most-missing first), minus
 * anything this pass already holds. Each row is then claimed one at a time with an atomic increment, so two
 * overlapping runs cannot both take it.
 */
async function claimBatch(limit: number): Promise<QueueRow[]> {
  const { data, error } = await supabase
    .from('job_enrichment_queue')
    .select('job_id, body_text, missing_count')
    .order('missing_count', { ascending: false })
    .order('first_seen_at', { ascending: true })
    .limit(limit * 4);
  if (error) throw new Error(`queue read failed: ${error.message}`);

  const candidates = (data ?? []) as { job_id: string; body_text: string | null }[];
  const claimed: QueueRow[] = [];
  for (const candidate of candidates) {
    if (claimed.length >= limit) break;
    const { data: owned, error: claimError } = await supabase.rpc('claim_extraction_row', {
      p_job_id: candidate.job_id, p_field_group: FIELD_GROUP, p_worker: WORKER_ID, p_max_attempts: MAX_ATTEMPTS,
    });
    if (claimError) throw new Error(`claim failed for ${candidate.job_id}: ${claimError.message}`);
    if (owned && owned.length) {
      claimed.push({ job_id: candidate.job_id, body_text: candidate.body_text, attempts: Number(owned[0].attempts ?? 1) });
    }
  }
  return claimed;
}

async function resolveText(row: QueueRow): Promise<{ text: string; source: 'queue' | 'stored' | 'page' }> {
  if (row.body_text && row.body_text.length >= MIN_BODY_CHARS) return { text: row.body_text, source: 'queue' };
  const { data } = await supabase.from('job_descriptions').select('description_text').eq('job_id', row.job_id).maybeSingle();
  const stored = (data?.description_text as string | null) ?? '';
  if (stored.length >= MIN_BODY_CHARS) return { text: stored, source: 'stored' };

  const { data: job } = await supabase.from('jobs').select('apply_url').eq('id', row.job_id).maybeSingle();
  const url = (job?.apply_url as string | null) ?? null;
  if (!url) return { text: '', source: 'page' };
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': 'careerhound-enrich-worker/1.0 (+https://careermonke.com)' },
      signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
    });
    if (!res.ok) return { text: '', source: 'page' };
    return { text: jobDescriptionText(await res.text(), true), source: 'page' };
  } catch {
    return { text: '', source: 'page' };
  }
}

function groqKeys(): string[] {
  return (process.env.GROQ_API_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean);
}

/** Same prompt, same numbered lines, same contract - only the transport differs. */
async function callGroq(text: string): Promise<SpaceResponse> {
  const numbered = text.split('\n').map((line, i) => `${i + 1}\t${line}`).join('\n');
  const keys = groqKeys();
  let lastError = 'no key';
  for (const key of keys) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: GROQ_MODEL,
        temperature: 0,
        top_p: 1,
        max_tokens: 2048,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `Numbered posting lines:\n${numbered}` },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status === 429 || res.status >= 500) { lastError = `${res.status}`; continue; }
    if (!res.ok) throw new Error(`groq returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
    const raw = body.choices?.[0]?.message?.content ?? '';
    return {
      extraction: JSON.parse(raw),
      dropped_unevidenced: 0,
      seconds: 0,
      usage: { prompt_tokens: body.usage?.prompt_tokens, completion_tokens: body.usage?.completion_tokens },
      model: { repo: GROQ_MODEL, file: 'groq' },
    };
  }
  throw new Error(`groq: every key refused the request (last ${lastError})`);
}

async function callModel(text: string): Promise<SpaceResponse> {
  if (PROVIDER === 'groq') return callGroq(text);
  const base = (process.env.EXTRACT_URL || '').replace(/\/$/, '');
  const res = await fetch(`${base}/extract`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(process.env.EXTRACT_AUTH_TOKEN ? { authorization: `Bearer ${process.env.EXTRACT_AUTH_TOKEN}` } : {}),
    },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`model returned ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as SpaceResponse;
}

/** The queue is a view, so a row's state lives in job_enrichment, not in the queue. */
async function markState(jobId: string, status: 'pending' | 'failed' | 'skipped' | 'ok', error?: string): Promise<void> {
  await supabase.from('job_enrichment')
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
  const { error } = await supabase.from('job_enrichment').upsert(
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

  const batch = await claimBatch(LIMIT);
  counts.claimed = batch.length;
  console.log(`[worker] claimed ${batch.length} rows as ${WORKER_ID}`);

  let rateLimited = false;
  const processed = new Set<string>();

  for (const row of batch) {
    if (rateLimited) break;
    const { text, source } = await resolveText(row);
    processed.add(row.job_id);
    if (text.length < MIN_BODY_CHARS) {
      counts.skipped_no_text++;
      await markState(row.job_id, 'skipped', 'no text: queue body, stored body and page all short');
      continue;
    }
    const bodyHash = await sha256(text);

    let response: SpaceResponse;
    try {
      response = await callModel(text);
    } catch (err) {
      const message = (err as Error).message;
      // A rate limit is not this row's fault: stop the run and put everything unprocessed back, rather than spending
      // the rest of the batch on 429s. Measured 22 Dec: the free tier is 100 requests per DAY, so a batch that keeps
      // going after the first 429 burns attempts for nothing.
      if (/\b429\b/.test(message)) {
        rateLimited = true;
        counts.rate_limited = (counts.rate_limited ?? 0) + 1;
        await markState(row.job_id, 'pending', `rate limited: ${message}`.slice(0, 400));
        break;
      }
      counts.failed_model++;
      const retryable = row.attempts < MAX_ATTEMPTS;
      await markState(row.job_id, retryable ? 'pending' : 'failed', `model: ${message}`.slice(0, 400));
      continue;
    }

    const result = validateExtraction(response.extraction, text);
    const modelName = `${response.model?.repo ?? 'unknown'}/${response.model?.file ?? ''}`;
    const tokensIn = response.usage?.prompt_tokens ?? 0;
    const tokensOut = response.usage?.completion_tokens ?? 0;

    if (!result.ok) {
      counts.rejected++;
      for (const issue of result.issues) counts.issues_by_code[issue.code] = (counts.issues_by_code[issue.code] ?? 0) + 1;
      await record(row, {
        status: 'failed', bodyHash, output: null,
        evidence: { source, dropped_unevidenced: response.dropped_unevidenced },
        rejected: result.issues, model: modelName, tokensIn, tokensOut,
      });
      await markState(row.job_id, 'failed', 'contract: see job_enrichment.rejected');
      continue;
    }

    await record(row, {
      status: 'done', bodyHash, output: result.value,
      evidence: { source, dropped_unevidenced: response.dropped_unevidenced },
      rejected: null, model: modelName, tokensIn, tokensOut,
    });
    await markState(row.job_id, 'ok');
    counts.written++;
  }

  // Anything claimed but never reached goes back to pending, so the next run picks it up instead of it ageing out.
  for (const row of batch) {
    if (processed.has(row.job_id)) continue;
    await markState(row.job_id, 'pending', 'released: run stopped early');
    counts.released = (counts.released ?? 0) + 1;
  }

  if (rateLimited) console.error('[worker] stopped early on a provider rate limit; remaining rows released.');
  console.log(JSON.stringify({ worker: WORKER_ID, contract: EXTRACTION_CONTRACT_VERSION, ...counts }, null, 1));
}

main().catch((err) => {
  console.error('[worker] fatal', err);
  process.exit(1);
});
