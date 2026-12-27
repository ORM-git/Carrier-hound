/**
 * The extraction contract: what a model may return, and what may be written.
 *
 * The model is a swappable slot, so the contract is the thing that has to hold. These cells pin the rules that make a
 * wrong answer harmless: nothing without a quote, nothing inferred outside the three fields a reader expects us to
 * reason about, and a silent posting recorded as unknown with a null value rather than filled in.
 *
 * Run: npx tsx scripts/test-extraction-contract.ts
 */
import assert from 'assert';
import {
  EXTRACTION_CONTRACT_VERSION,
  validateExtraction,
  isTitleCaseKeyword,
  looksSingular,
  type Extraction,
} from '../src/lib/jobs/extraction/contract';
import { describeInput, CUT_FLOOR } from '../src/lib/jobs/extraction/input';
import { DESCRIPTION_STORE_CHARS } from './utils/sanitizer';
import { classifyModelError, extractViaGroq, numberedLines, parseRetryAfterMs } from '../src/lib/jobs/extraction/transport';
import { TokenPacer } from '../src/lib/jobs/extraction/pace';
import { trimSummaryInPayload, SUMMARY_MAX_CHARS } from '../src/lib/jobs/extraction/summary';

const POSTING = [
  'Senior Backend Engineer',
  'We are hiring a Senior Backend Engineer to own our extraction pipeline.',
  'Responsibilities',
  '- Own the ingest pipeline end to end',
  '- Review adapter changes and keep the queue healthy',
  'Requirements',
  '- 5+ years of experience with TypeScript and Postgres',
  '- Experience running queues at scale',
  'Benefits',
  '- 401(k) with company match',
  '- Dental and vision insurance',
  'Location: Austin, TX (hybrid)',
].join('\n');

const summary = (n: number) => 'A'.repeat(n);

function base(): any {
  return {
    contract_version: EXTRACTION_CONTRACT_VERSION,
    sections: {
      responsibilities: [{ text: 'Own the ingest pipeline end to end', evidence: [{ line: 4, quote: 'Own the ingest pipeline end to end' }] }],
      required: [{ text: '5+ years with TypeScript and Postgres', evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }] }],
      preferred: [],
      benefits: [{ text: '401(k) with company match', evidence: [{ line: 10, quote: '401(k) with company match' }] }],
    },
    keywords: ['TypeScript', 'Postgres', 'Queue Management', 'Ingest Pipeline', 'Adapter Review', 'Backend Engineering'].map((term) => ({
      term,
      evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }],
    })),
    summary: summary(240),
    facts: {
      location: { value: 'Austin, TX', confidence: 'stated', evidence: [{ line: 12, quote: 'Location: Austin, TX (hybrid)' }] },
      employment_type: { value: 'full_time', confidence: 'inferred', basis: 'no employment type stated; full-time assumed for a salaried engineering role' },
      work_model: { value: 'hybrid', confidence: 'stated', evidence: [{ line: 12, quote: 'Location: Austin, TX (hybrid)' }] },
      seniority_band: { value: 'senior', confidence: 'stated', evidence: [{ line: 1, quote: 'Senior Backend Engineer' }] },
      salary: { value: null, confidence: 'unknown' },
      years_experience: { value: { min: 5, max: null }, confidence: 'stated', evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }] },
      travel_percent: { value: null, confidence: 'unknown' },
    },
  };
}

const codes = (payload: unknown) => {
  const r = validateExtraction(payload, POSTING);
  return r.ok ? [] : r.issues.map((i) => i.code);
};

// Cell 1 - a well-formed payload validates and comes back typed.
{
  const r = validateExtraction(base(), POSTING);
  assert.ok(r.ok, `expected ok, got ${JSON.stringify(!r.ok && r.issues)}`);
  assert.strictEqual((r.value as Extraction).sections.required.length, 1);
}

// Cell 2 - an item whose quote is not in the posting is rejected, not flagged.
{
  const p = base();
  p.sections.required[0].evidence = [{ line: 7, quote: 'Experience with Kubernetes operators' }];
  assert.deepStrictEqual(codes(p), ['not_in_source']);
}

// Cell 3 - an item with no evidence at all cannot be written.
{
  const p = base();
  p.sections.responsibilities[0].evidence = [];
  assert.deepStrictEqual(codes(p), ['confidence_requires_evidence']);
}

// Cell 4 - `stated` without a quote is refused; `inferred` without a basis is refused.
{
  const p = base();
  p.facts.location = { value: 'Austin, TX', confidence: 'stated' };
  assert.deepStrictEqual(codes(p), ['confidence_requires_evidence']);

  const q = base();
  q.facts.seniority_band = { value: 'senior', confidence: 'inferred' };
  assert.deepStrictEqual(codes(q), ['confidence_requires_basis']);
}

// Cell 5 - only the three fields a reader expects us to reason about may be inferred.
{
  const p = base();
  p.facts.years_experience = { value: { min: 5, max: null }, confidence: 'inferred', basis: 'title says Senior' };
  assert.deepStrictEqual(codes(p), ['inferred_not_allowed']);

  const q = base();
  q.facts.salary = { value: { min: 100000, max: 140000, currency: 'USD', period: 'year' }, confidence: 'inferred', basis: 'market rate' };
  assert.deepStrictEqual(codes(q), ['inferred_not_allowed']);
}

// Cell 6 - unknown means null. A value under `unknown` is a silent guess and is refused.
{
  const p = base();
  p.facts.salary = { value: { min: 1, max: 2, currency: 'USD', period: 'year' }, confidence: 'unknown' };
  assert.deepStrictEqual(codes(p), ['unknown_requires_null']);
}

// Cell 7 - an unsupported section is an empty array, never an absent key.
{
  const p = base();
  delete p.sections.preferred;
  assert.deepStrictEqual(codes(p), ['missing']);
}

// Cell 8 - keywords: count, shape and duplicates are enforced.
{
  const p = base();
  p.keywords = p.keywords.slice(0, 4);
  assert.deepStrictEqual(codes(p), ['out_of_range']);

  const q = base();
  q.keywords[0].term = 'typescript and postgres databases';
  assert.deepStrictEqual(codes(q), ['bad_shape']);

  const r = base();
  r.keywords[1].term = 'TypeScript';
  assert.deepStrictEqual(codes(r), ['duplicate']);
}

// Cell 9 - a stub summary is rejected and an over-long one is rejected. The floor is not a length requirement: it
// moved from 217 to 80 on 22 Dec, once the prompt stopped asking for a length and every model ignored the count.
{
  const p = base();
  p.summary = summary(40);
  assert.deepStrictEqual(codes(p), ['out_of_range']);
  const q = base();
  q.summary = summary(400);
  assert.deepStrictEqual(codes(q), ['out_of_range']);
}

// Cell 10 - the contract version is pinned, so a new model shape cannot drift in silently.
{
  const p = base();
  p.contract_version = 'job-extraction-v2';
  assert.deepStrictEqual(codes(p), ['bad_shape']);
}

// Cell 11 - keyword shape helpers behave on the cases that actually show up.
{
  assert.ok(isTitleCaseKeyword('TypeScript'));
  assert.ok(isTitleCaseKeyword('Queue Management'));
  assert.ok(isTitleCaseKeyword('AWS Lambda'));
  assert.ok(!isTitleCaseKeyword('queue management'));
  assert.ok(!isTitleCaseKeyword('a b c d e'));
  assert.ok(looksSingular('TypeScript'));
  assert.ok(looksSingular('Postgres'), 'a proper noun ending in s is not a plural');
  assert.ok(looksSingular('Kubernetes'));
  assert.ok(!looksSingular('Kubernetes Clusters'), 'the helper still spots an obvious plural for the prompt to fix');
  assert.ok(looksSingular('Analytics'));
  assert.ok(looksSingular('Apache Airflow'));
  // Not a validation rule: a term the helper dislikes is still writable, because shape cannot separate the two.
  {
    const p = base();
    p.keywords[0].term = 'Backend Developers';
    assert.deepStrictEqual(codes(p), []);
  }
}

// Cell 12 - a range that contradicts itself is refused.
{
  const p = base();
  p.facts.years_experience = { value: { min: 8, max: 3 }, confidence: 'stated', evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }] };
  assert.deepStrictEqual(codes(p), ['bad_shape']);
}

// Cell 13 - the Space and the worker must send the same prompt; drift here is a silent behaviour change.
{
  const fs = require('node:fs') as typeof import('node:fs');
  const { SYSTEM_PROMPT } = require('../src/lib/jobs/extraction/prompt') as typeof import('../src/lib/jobs/extraction/prompt');
  const py = fs.readFileSync(new URL('../space/app.py', import.meta.url), 'utf8');
  const start = py.indexOf('SYSTEM_PROMPT = """');
  assert.ok(start >= 0, 'space/app.py no longer defines SYSTEM_PROMPT');
  const from = start + 'SYSTEM_PROMPT = """'.length;
  const end = py.indexOf('"""', from);
  const spacePrompt = py.slice(from, end);
  assert.strictEqual(spacePrompt.trim(), SYSTEM_PROMPT.trim(), 'space/app.py and src/lib/jobs/extraction/prompt.ts have drifted');
}
(async () => {
// Cells 14-17 - the provider guard: a dead or exhausted endpoint must refuse a batch, not spend it.
{
  const { assertProviderHealthy, readProviderConfig, ProviderUnavailable } = require('../src/lib/jobs/extraction/provider') as typeof import('../src/lib/jobs/extraction/provider');

  const refuses = async (label: string, run: () => Promise<unknown>, expected: RegExp) => {
    let error: unknown = null;
    try { await run(); } catch (e) { error = e; }
    assert.ok(error instanceof ProviderUnavailable, `${label}: expected ProviderUnavailable, got ${String(error)}`);
    assert.ok(expected.test((error as Error).message), `${label}: message was "${(error as Error).message}"`);
  };

  // 14 - a space provider with no URL at all.
  await refuses('space, no URL', () => assertProviderHealthy(readProviderConfig({ EXTRACT_PROVIDER: 'space' }), 25), /EXTRACT_URL is not set/);

  // 15 - a space provider whose endpoint is not there. This is the Space-stopped case: nothing listening.
  await refuses(
    'space, dead endpoint',
    () => assertProviderHealthy(readProviderConfig({ EXTRACT_PROVIDER: 'space', EXTRACT_URL: 'http://127.0.0.1:9' }), 25),
    /space health probe failed/,
  );

  // 16 - a groq provider with no key at all.
  await refuses('groq, no keys', () => assertProviderHealthy(readProviderConfig({ EXTRACT_PROVIDER: 'groq' }), 25), /GROQ_API_KEYS is not set/);

  // 17 - a model the catalogue does not serve, and a quota below the batch size. Both must refuse before any claim.
  const stub = (body: unknown, headers: Record<string, string> = {}) =>
    (async (url: string) => {
      if (String(url).endsWith('/models')) {
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
      }
      return { ok: true, status: 200, headers: { get: (k: string) => headers[k] ?? null }, json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;

  const cfg = readProviderConfig({ EXTRACT_PROVIDER: 'groq', GROQ_API_KEYS: 'k1', GROQ_MODEL: 'openai/gpt-oss-20b' });
  await refuses('groq, model absent', () => assertProviderHealthy(cfg, 25, stub({ data: [{ id: 'other-model' }] })), /does not serve/);
  await refuses(
    'groq, quota below batch',
    () => assertProviderHealthy(cfg, 25, stub({ data: [{ id: 'openai/gpt-oss-20b' }] }, { 'x-ratelimit-remaining-requests': '3' })),
    /quota: 3 requests left today/,
  );

  // And the positive case, so the guard is not simply refusing everything.
  const healthy = await assertProviderHealthy(
    cfg, 25, stub({ data: [{ id: 'openai/gpt-oss-20b' }] }, { 'x-ratelimit-remaining-requests': '99' }),
  );
  assert.strictEqual(healthy.remainingQuota, 99);
}
// Cells 18-19 - the ugly cases the corpus actually has, not a tidy fixture.
{
  const { jobDescriptionText } = require('../src/lib/jobs/descriptionText') as typeof import('../src/lib/jobs/descriptionText');

  // 18 - a span inside a word. The rendered sentence is what a model quotes; the raw body cannot match it. The
  // normalised body is the only text both sides may see.
  const html = '<ul><li>An<span style="color: rgb(0, 0, 0);">alyze requirements, user stories, and wireframes in a cross-functional agile team</span></li></ul>';
  const normalized = jobDescriptionText(html, true);
  const quoted = 'Analyze requirements, user stories, and wireframes in a cross-functional agile team';
  const payload: any = {
    contract_version: EXTRACTION_CONTRACT_VERSION,
    sections: { responsibilities: [{ text: quoted, evidence: [{ line: 1, quote: quoted }] }], required: [], preferred: [], benefits: [] },
    keywords: ['Requirements Analysis', 'Wireframes', 'User Stories', 'Agile Delivery', 'Cross Functional', 'Backend Engineering'].map((term) => ({
      term, evidence: [{ line: 1, quote: quoted }],
    })),
    summary: 'A'.repeat(240),
    facts: Object.fromEntries(['location', 'employment_type', 'work_model', 'seniority_band', 'salary', 'years_experience', 'travel_percent'].map((k) => [k, { value: null, confidence: 'unknown' }])),
  };
  // Against the raw body the quote is absent - this is the failure we saw in production on job 00013629.
  const raw = validateExtraction(payload, html);
  assert.ok(!raw.ok && raw.issues.some((i) => i.code === 'not_in_source'), 'raw HTML must fail the quote check');
  // Against the normalised body the same quote validates.
  const fixed = validateExtraction(payload, normalized);
  assert.ok(fixed.ok, `normalised body should validate, got ${JSON.stringify(!fixed.ok && fixed.issues)}`);

  // 19 - a quote that wraps across a line break, and one that is cut by the cap. Wrapped must pass; half-there must not.
  const wrapped = 'Responsibilities\n- Own the ingest pipeline end to end\n  across three services and two teams\n- Review adapter changes';
  const wrappedPayload: any = JSON.parse(JSON.stringify(payload));
  wrappedPayload.sections.responsibilities[0] = {
    text: 'Own the ingest pipeline end to end across three services and two teams',
    evidence: [{ line: 2, quote: 'Own the ingest pipeline end to end across three services and two teams' }],
  };
  wrappedPayload.keywords.forEach((k: any) => { k.evidence = [{ line: 2, quote: 'Own the ingest pipeline end to end across three services and two teams' }]; });
  assert.ok(validateExtraction(wrappedPayload, wrapped).ok, 'a quote spanning a wrapped line must pass');

  const capped = wrapped.slice(0, wrapped.indexOf('two teams') + 3); // the sentence is cut mid-way, as at the cap
  const cut = validateExtraction(wrappedPayload, capped);
  assert.ok(!cut.ok && cut.issues.some((i) => i.code === 'not_in_source'), 'a quote cut by the cap must fail');
}
// Cells 20-21 - a claim with no quote gets its evidence located in the text, or it stays rejected.
{
  const { locateMissingEvidence } = require('../src/lib/jobs/extraction/contract') as typeof import('../src/lib/jobs/extraction/contract');
  const body = [
    'We build tools for teams.',
    'Requirements',
    '- Strong Kubernetes and Terraform experience',
    '- We do not use Excel for anything',
  ].join('\n');
  const facts = Object.fromEntries(['location', 'employment_type', 'work_model', 'seniority_band', 'salary', 'years_experience', 'travel_percent'].map((k) => [k, { value: null, confidence: 'unknown' }]));

  // 20 - no quote on the claims, but the names are in the body: evidence is the line each was found on.
  const payload: any = {
    contract_version: EXTRACTION_CONTRACT_VERSION,
    sections: { responsibilities: [], required: [{ text: 'Kubernetes', evidence: [] }], preferred: [], benefits: [] },
    keywords: ['Kubernetes', 'Terraform', 'Excel', 'Requirements', 'Teams', 'Tools'].map((term) => ({ term, evidence: [] })),
    summary: 'A'.repeat(240),
    facts,
  };
  const result = locateMissingEvidence(payload, body);
  assert.strictEqual(result.located, 7, `expected 7 located, got ${result.located}`);
  assert.deepStrictEqual(result.notFound, []);
  const req = result.payload.sections.required[0];
  assert.strictEqual(req.evidence[0].line, 3, 'evidence must be the line the name was found on');
  assert.ok(req.evidence[0].quote.includes('Kubernetes and Terraform'), 'evidence must be the actual line, not a rebuilt sentence');
  assert.ok(validateExtraction(result.payload, body).ok, 'after locating, the payload validates');

  // 21 - a name that is NOT in the body stays rejected, and the negation case is the documented limitation.
  const absent: any = JSON.parse(JSON.stringify(payload));
  absent.keywords.push({ term: 'Blockchain', evidence: [] });
  const second = locateMissingEvidence(absent, body);
  assert.deepStrictEqual(second.notFound, ['Blockchain']);
  const rejected = validateExtraction(second.payload, body);
  assert.ok(!rejected.ok && rejected.issues.some((i) => i.path === 'keywords[6].evidence'), 'an unlocatable claim must still be rejected');

  const negative = result.payload.keywords.find((k: any) => k.term === 'Excel');
  assert.ok(negative.evidence[0].quote.includes('do not use Excel'), 'the gate accepts a negation - this is the documented limitation');

  // 22 - a stored body cut at the cap is labelled truncated, so a fill number can separate cut inputs from whole ones.
  const cut = 'Requirements\n- Strong Kubernetes and Terraform experience\n' + 'x'.repeat(CUT_FLOOR - 40) + '...';
  const cutProvenance = describeInput(cut, 'stored_text');
  assert.strictEqual(cutProvenance.truncated, true, 'a stored body ending in the cap marker is truncated');
  assert.strictEqual(cutProvenance.truncation, 'ellipsis_at_cap');
  assert.strictEqual(cutProvenance.input_source, 'stored_text');

  // 23 - the same text read at ingest is whole: the adapter's copy never carried the cap.
  assert.strictEqual(describeInput(cut, 'ingest_full').truncated, false, 'ingest_full is never labelled truncated');
  assert.strictEqual(describeInput(cut, 'refetched_page').truncated, false, 'a re-fetched page is never labelled truncated');

  // 24 - a posting that ends in its own ellipsis, well under the cap, is not called truncated.
  assert.strictEqual(describeInput('Apply now...', 'stored_text').truncated, false, 'a short body ending in ... is not a cut');

  // 25 - the line numbers the prompt asks for and the validator checks are 1-based and produced in one place.
  assert.strictEqual(numberedLines('a\nb'), '1\ta\n2\tb');

  // 26 - a heavy-markup row is cut at 4,000 raw and strips to 1,733 characters. Judging the cut by the stripped length
  // called it whole; the test belongs on the stored string. Real row: job 4b5c2b51.
  const rawStored = '<p>' + '<span style="font-weight: 400;">Java</span> '.repeat(400) + 'enthusias...';
  const stripped = 'Java '.repeat(400) + 'enthusias...';
  assert.ok(rawStored.length >= CUT_FLOOR && stripped.length < rawStored.length / 4);
  assert.strictEqual(describeInput(stripped, 'stored_text').truncated, false, 'stripped length alone cannot see the cut');
  assert.strictEqual(describeInput(stripped, 'stored_text', rawStored).truncated, true, 'the stored string shows the cut');
  assert.strictEqual(describeInput(stripped, 'ingest_full', rawStored).truncated, false, 'the adapter copy is whole');

  // 27 - a cut body's last line ends mid-word and the model copies it faithfully. The item keeps the requirement and
  // loses the broken word and the words left dangling after it. Real text, job 4b5c2b51, 22 Dec.
  const { trimTruncatedItems: trim, trimTruncatedTail, ITEM_MAX_CHARS } = require('../src/lib/jobs/extraction/contract') as typeof import('../src/lib/jobs/extraction/contract');
  assert.strictEqual(
    trimTruncatedTail('Successfully applied some Agile/XP/Scrum practices and are enthusias...'),
    'Successfully applied some Agile/XP/Scrum practices',
    'the partial word and the dangling joining words go, the requirement stays',
  );
  assert.strictEqual(trimTruncatedTail('8+ years of experience in a similar role'), '8+ years of experience in a similar role', 'a text with no marker is untouched');

  const cutPayload: any = base();
  cutPayload.sections.required[0] = {
    text: 'Successfully applied some Agile/XP/Scrum practices and are enthusias...',
    evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }],
  };
  const trimmedPayload = trim(cutPayload, true);
  assert.strictEqual(trimmedPayload.trimmed, 1);
  assert.strictEqual((trimmedPayload.payload as any).sections.required[0].text, 'Successfully applied some Agile/XP/Scrum practices');
  assert.ok(validateExtraction(trimmedPayload.payload, POSTING).ok, 'the trimmed payload still validates, and the quote was not re-checked against the text');

  // 28 - a whole row is never reworded, marker or not.
  const whole = trim(cutPayload, false);
  assert.strictEqual(whole.trimmed, 0);
  assert.strictEqual(whole.payload, cutPayload, 'a complete body comes back byte-exact');

  // 30 - the provider's problem is not the row's problem, and the split decides whether a row spends an attempt.
  for (const message of [
    'groq: every key refused the request (last 429)',
    'groq returned 503: upstream unavailable',
    'model returned 429: quota',
    'The operation was aborted due to timeout',
    'fetch failed',
    'connect ECONNREFUSED 127.0.0.1:8080',
  ]) {
    assert.strictEqual(classifyModelError(message), 'provider', `${message} is the provider's fault, not the row's`);
  }
  for (const message of [
    'groq returned unparseable content (finish_reason=length, 0 chars): ',
    'model returned 400: bad request',
  ]) {
    assert.strictEqual(classifyModelError(message), 'row', `${message} is this row's own failure`);
  }

  // 31 - the summary ceiling is held in code and applied BEFORE the gate. The first cut trimmed at write time, after
  // validateExtraction had already rejected the row: a repair that runs after the gate is decoration.
  const longSummary: any = base();
  longSummary.summary = 'This role owns the pipeline. ' + 'It also reviews adapters and keeps the queue healthy. '.repeat(8);
  assert.ok(longSummary.summary.length > SUMMARY_MAX_CHARS);
  assert.ok(!validateExtraction(longSummary, POSTING).ok, 'over the ceiling the row is rejected as it stands');
  const fixed = trimSummaryInPayload(longSummary);
  assert.strictEqual(fixed.trimmed, true);
  assert.ok((fixed.payload as any).summary.length <= SUMMARY_MAX_CHARS);
  assert.ok(validateExtraction(fixed.payload, POSTING).ok, 'trimmed before the gate, the same row now passes');
  assert.ok((fixed.payload as any).summary.trimEnd().endsWith('.'), 'the trim lands on a sentence end when one is close enough');

  // 32 - a summary already inside the ceiling is left alone, character for character.
  const inside: any = base();
  assert.strictEqual(trimSummaryInPayload(inside).trimmed, false);
  assert.strictEqual((trimSummaryInPayload(inside).payload as any).summary, inside.summary);

  // 33 - the floor rejects a stub, not a short honest summary. 80 was the owner's call on 22 Dec once the prompt
  // stopped asking for a length; a 79-character summary still fails, an 80-character one passes.
  const { SUMMARY_MIN_CHARS: FLOOR } = require('../src/lib/jobs/extraction/contract') as typeof import('../src/lib/jobs/extraction/contract');
  const stub: any = base();
  stub.summary = 'A'.repeat(FLOOR - 1);
  assert.ok(!validateExtraction(stub, POSTING).ok, 'below the floor the row is still rejected');
  stub.summary = 'A'.repeat(FLOOR);
  assert.ok(validateExtraction(stub, POSTING).ok, 'at the floor it passes');

  // 29 - no marker anywhere means no change, even on a truncated row.
  const noMarker: any = base();
  assert.strictEqual(trim(noMarker, true).trimmed, 0, 'nothing ends in a marker, so nothing is trimmed');
  assert.strictEqual(trim(noMarker, true).fitted, 0, 'and nothing is over the item ceiling');

  // 35 - an item over ITEM_MAX_CHARS used to come back with trimmed_items 0 and then fail the gate as out_of_range,
  // which spends an attempt and leaves the posting unextracted. It is fitted whatever the row, at a sentence end when
  // one keeps enough of the item.
  const longItem: any = base();
  const sentence = 'Own the ingest pipeline end to end and review every adapter change before it ships. ';
  const written = sentence.repeat(6).trim(); // ~480 chars, over the 400 ceiling
  longItem.sections.responsibilities[0] = {
    text: written,
    evidence: [{ line: 4, quote: 'Own the ingest pipeline end to end' }],
  };
  assert.ok(longItem.sections.responsibilities[0].text.length > ITEM_MAX_CHARS);
  assert.ok(!validateExtraction(longItem, POSTING).ok, 'over the item ceiling the row is rejected as it stands');
  const fittedWhole = trim(longItem, false);
  assert.strictEqual(fittedWhole.fitted, 1, 'the over-length item is fitted on a whole row');
  assert.strictEqual(fittedWhole.trimmed, 0, 'nothing was truncated, so nothing was tail-trimmed');
  const fittedText = (fittedWhole.payload as any).sections.responsibilities[0].text as string;
  assert.ok(fittedText.length <= ITEM_MAX_CHARS, `the fitted item is inside the ceiling (${fittedText.length})`);
  assert.ok(fittedText.endsWith('.'), 'the fit lands on a sentence end when one keeps enough of the item');
  assert.ok(written.startsWith(fittedText), 'the fitted item is a prefix of what the model wrote, not a rewrite');
  assert.ok(validateExtraction(fittedWhole.payload, POSTING).ok, 'fitted before the gate, the same row now passes');

  // 36 - with no sentence end close enough to the ceiling the fit lands on the last word boundary, never mid-word.
  const runOn: any = base();
  runOn.sections.required[0] = {
    text: 'TypeScript Postgres '.repeat(30).trim(), // 629 chars, no sentence end at all
    evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }],
  };
  const fittedRunOn = trim(runOn, false);
  assert.strictEqual(fittedRunOn.fitted, 1);
  const runOnText = (fittedRunOn.payload as any).sections.required[0].text as string;
  assert.ok(runOnText.length <= ITEM_MAX_CHARS, `the run-on item is inside the ceiling (${runOnText.length})`);
  assert.strictEqual(runOnText, 'TypeScript Postgres '.repeat(30).trim().slice(0, runOnText.length), 'the fit is a prefix of the text');
  assert.ok(/[A-Za-z]$/.test(runOnText), 'the fit stops after a whole word, never in the middle of one');
  assert.ok(validateExtraction(fittedRunOn.payload, POSTING).ok, 'the run-on row now passes the gate too');

  // 37 - an item exactly at the ceiling is untouched: the repair is for what the gate would reject, not a tidy-up.
  const atCeiling: any = base();
  atCeiling.sections.required[0] = {
    text: 'x'.repeat(ITEM_MAX_CHARS),
    evidence: [{ line: 7, quote: '5+ years of experience with TypeScript and Postgres' }],
  };
  assert.strictEqual(trim(atCeiling, false).fitted, 0, 'an item at the ceiling is already inside it');

  // 38 - the cut floor follows the storage cap. Two numbers that must agree, in two files: if the cap moves and the
  // floor does not, every body over the old floor is labelled truncated and gets reworded when it was whole.
  assert.strictEqual(CUT_FLOOR, DESCRIPTION_STORE_CHARS - 100, 'the cut floor is the storage cap less the trim margin');

  // 34 - the budget is arithmetic, not hope: 8,000 tokens a minute per key against ~1,600 a row is ten rows a minute
  // on two keys and five on one, and a run only claims what it can afford to write.
  const t0 = 1_000_000;
  const twoKeys = new TokenPacer({ keys: ['k1', 'k2'], perKeyWindowTokens: 8000, tokensPerRow: 1600, windowMs: 60_000, now: () => t0 });
  assert.strictEqual(twoKeys.rowsPerMinute(), 10, 'two keys carry ten rows a minute');
  assert.strictEqual(twoKeys.batchCap(20), 200, 'a twenty-minute run may claim two hundred rows');
  assert.strictEqual(new TokenPacer({ keys: ['k1'], perKeyWindowTokens: 8000, tokensPerRow: 1600 }).rowsPerMinute(), 5, 'one key carries five');
  assert.strictEqual(twoKeys.batchCap(0), 10, 'a zero-minute budget still allows one minute of work, never zero rows');

  // 35 - the pacer spends before the call, so it runs out on paper and waits instead of spending a request to find out.
  const budget = new TokenPacer({ keys: ['k1', 'k2'], perKeyWindowTokens: 8000, tokensPerRow: 1600, windowMs: 60_000, now: () => t0 });
  for (let i = 0; i < 10; i += 1) {
    const { waitMs } = budget.next(t0);
    assert.strictEqual(waitMs, 0, `row ${i + 1} is inside the first minute's budget`);
  }
  const eleventh = budget.next(t0);
  assert.strictEqual(eleventh.waitMs, 60_000, 'the eleventh row waits out the window rather than firing and collecting a 429');
  assert.ok(budget.waitedMs >= 60_000, 'the wait is recorded for the run summary');
  const afterWait = budget.next(t0 + 60_000);
  assert.strictEqual(afterWait.waitMs, 0, 'once the window has passed there is room again');

  // 36 - a key that refused is spent for its window whatever the arithmetic believed.
  const refusedPacer = new TokenPacer({ keys: ['k1', 'k2'], perKeyWindowTokens: 8000, tokensPerRow: 1600, windowMs: 60_000, now: () => t0 });
  refusedPacer.noteRefusal('k1', 60_000, t0);
  const nextAfterRefusal = refusedPacer.next(t0);
  assert.strictEqual(nextAfterRefusal.key, 'k2', 'the other key is used first, with no wait');
  assert.strictEqual(nextAfterRefusal.waitMs, 0);
  refusedPacer.noteRefusal('k2', 60_000, t0);
  assert.ok(refusedPacer.next(t0).waitMs > 0, 'with both keys refused the pacer waits instead of hammering them');

  // 37 - a 429 is waited out on the key that gave it, for as long as retry-after says, and the row still lands.
  const groqOpts = { model: 'openai/gpt-oss-20b' };
  const okBody = { choices: [{ message: { content: JSON.stringify(base()) } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
  const waits: number[] = [];
  let calls = 0;
  const retryAfterFetch = (async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '2' : null) },
        text: async () => JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Rate limit reached on tokens per minute' } }),
      } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => okBody } as unknown as Response;
  }) as unknown as typeof fetch;
  const retried = await extractViaGroq('body', {
    ...groqOpts,
    keys: ['k1', 'k2'],
    fetchImpl: retryAfterFetch,
    retry: { attempts: 2, sleep: async (ms: number) => { waits.push(ms); } },
  });
  assert.deepStrictEqual(waits, [2000], 'retry-after is honoured, in milliseconds, before retrying');
  assert.strictEqual(calls, 2, 'the retry goes to the same key, so the second key is untouched');
  assert.strictEqual(retried.key, 'k1', 'the row reports which key served it');

  const expectRejects = async (label: string, fn: () => Promise<unknown>, pattern: RegExp): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      assert.match((err as Error).message, pattern, label);
      return;
    }
    assert.fail(`${label}: expected a rejection`);
  };

  // 38 - with no retry-after the wait is a short exponential on the same key, not an immediate hop to the next one.
  const backoffs: number[] = [];
  let backoffCalls = 0;
  const alwaysRefuses = (async () => {
    backoffCalls += 1;
    return {
      ok: false,
      status: 429,
      headers: { get: () => null },
      text: async () => JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'Rate limit reached on tokens per minute' } }),
    } as unknown as Response;
  }) as unknown as typeof fetch;
  await expectRejects(
    'groq, every key refuses',
    () => extractViaGroq('body', {
      ...groqOpts,
      keys: ['k1'],
      fetchImpl: alwaysRefuses,
      retry: { attempts: 3, sleep: async (ms: number) => { backoffs.push(ms); } },
    }),
    /every key refused the request \(last 429 rate_limit_exceeded: Rate limit reached on tokens per minute\)/,
  );
  assert.deepStrictEqual(backoffs, [500, 1000], 'the backoff doubles on the same key before the key is given up');
  assert.strictEqual(backoffCalls, 3, 'three attempts on one key, not three keys');

  // 39 - the refusal keeps the provider's words, which is what names the fix, and still classifies as the provider's fault.
  const refusalMessage = 'groq: every key refused the request (last 429 rate_limit_exceeded: Rate limit reached on tokens per minute)';
  assert.strictEqual(classifyModelError(refusalMessage), 'provider', 'a refusal with detail is still the provider problem');

  // 40 - an auth failure is not a rate limit: it is fatal for the row, it is not retried, and it keeps the body.
  let authCalls = 0;
  const authFetch = (async () => {
    authCalls += 1;
    return { ok: false, status: 401, headers: { get: () => null }, text: async () => 'invalid api key' } as unknown as Response;
  }) as unknown as typeof fetch;
  await expectRejects(
    'groq, bad key',
    () => extractViaGroq('body', {
      ...groqOpts,
      keys: ['k1', 'k2'],
      fetchImpl: authFetch,
      retry: { attempts: 3, sleep: async () => { throw new Error('a 401 must not be waited out'); } },
    }),
    /groq returned 401: invalid api key/,
  );
  assert.strictEqual(authCalls, 1, 'a 401 stops at the first key instead of burning every key and every attempt');

  // 41 - retry-after is seconds or an HTTP date, and nonsense means "no advice" rather than a guess.
  assert.strictEqual(parseRetryAfterMs('3'), 3000);
  assert.strictEqual(parseRetryAfterMs('0'), 0);
  assert.strictEqual(parseRetryAfterMs('soon'), undefined);
  assert.strictEqual(parseRetryAfterMs(null), undefined);
  assert.strictEqual(parseRetryAfterMs(new Date(t0 + 5000).toUTCString(), t0), 5000);
  assert.strictEqual(parseRetryAfterMs('9999'), 15_000, 'a wild retry-after is capped, so one refusal cannot stall the run');
}

console.log('extraction contract: 41 cells passed');
})().catch((err) => { console.error(err); process.exit(1); });

