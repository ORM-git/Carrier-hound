/**
 * One posting, through the whole pipeline, with nothing stubbed except the transport you choose.
 *
 * Why this exists: the worker imports @supabase/supabase-js, which will not install in the build sandbox, so the only
 * way to exercise the real code path was to push it to main and wait for a cron. This runs the same pieces the worker
 * runs - normalisation, the provider guard, the transport, evidence location, the contract - on one body, and prints
 * the object that would be written plus the provenance that would be recorded with it.
 *
 * Run one real row against Groq:
 *   EXTRACT_PROVIDER=groq GROQ_API_KEYS=... npx tsx scripts/e2e-one-row.ts --text /tmp/row.txt
 *
 * Run the same row through the space transport against a stub that replays a captured payload (proves the /extract
 * contract and the plumbing without a model):
 *   npx tsx scripts/e2e-one-row.ts --text /tmp/row.txt --stub-payload /tmp/payload.json
 */
import { readFileSync } from 'fs';
import { createServer } from 'http';
import { jobDescriptionText } from '../src/lib/jobs/descriptionText';
import { locateMissingEvidence, trimTruncatedItems, validateExtraction } from '../src/lib/jobs/extraction/contract';
import { describeInput, type InputSource } from '../src/lib/jobs/extraction/input';
import { assertProviderHealthy, readProviderConfig } from '../src/lib/jobs/extraction/provider';
import { extractViaGroq, extractViaSpace, type ModelResponse } from '../src/lib/jobs/extraction/transport';

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

async function run(name: string, text: string, source: InputSource, raw: string, call: () => Promise<ModelResponse>): Promise<void> {
  const provenance = describeInput(text, source, raw);
  let response: ModelResponse;
  try {
    response = await call();
  } catch (err) {
    console.log(JSON.stringify({ pass: name, ok: false, transport_error: (err as Error).message, provenance }, null, 1));
    return;
  }
  const located = locateMissingEvidence(response.extraction as never, text);
  const trimmed = trimTruncatedItems(located.payload, provenance.truncated);
  const result = validateExtraction(trimmed.payload, text);
  const would_write = result.ok
    ? {
        status: 'ok',
        output: result.value,
        evidence: {
          ...provenance,
          located: located.located,
          trimmed_items: trimmed.trimmed,
          unlocatable: located.notFound.slice(0, 20),
          model: `${response.model?.repo ?? 'unknown'}/${response.model?.file ?? ''}`,
          tokens_in: response.usage?.prompt_tokens ?? 0,
          tokens_out: response.usage?.completion_tokens ?? 0,
        },
      }
    : { status: 'failed', rejected: result.issues, evidence: { ...provenance, located: located.located } };
  console.log(JSON.stringify({ pass: name, ok: result.ok, provenance, would_write }, null, 1));
}

(async () => {
  const path = arg('text');
  if (!path) throw new Error('--text is required');
  const raw = readFileSync(path, 'utf8');
  // Exactly what the worker does: one normalisation, before the model and before any quote is checked.
  const text = jobDescriptionText(raw, true);

  const stubPayload = arg('stub-payload');
  if (stubPayload) {
    const payload = JSON.parse(readFileSync(stubPayload, 'utf8'));
    const server = createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"ok"}'); return; }
      if (req.method === 'POST' && req.url === '/extract') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ extraction: payload, dropped_unevidenced: 0, seconds: 0, usage: { prompt_tokens: 0, completion_tokens: 0 }, model: { repo: 'stub', file: 'replay' } }));
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    await assertProviderHealthy({ kind: 'space', baseUrl, authToken: null, groqModel: null, groqKeys: [] }, 1);
    await run('space-stub', text, 'stored_text', raw, () => extractViaSpace(text, { baseUrl }));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  if ((process.env.EXTRACT_PROVIDER || '').toLowerCase() === 'groq') {
    const config = readProviderConfig();
    await assertProviderHealthy(config, 1);
    await run('groq', text, 'stored_text', raw, () => extractViaGroq(text, { keys: config.groqKeys, model: config.groqModel! }));
  }
})().catch((err) => { console.error(err); process.exit(1); });
