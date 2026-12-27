/**
 * Eightfold detail isolation (checklist row 182).
 *
 * A per-posting detail fetch that throws must not take down its board. On 20 Dec the eightfold adapter let
 * a non-retryable politeFetchJson error escape fetchJobs, so ONE posting whose position endpoint answered
 * 500 failed the entire tenant's board for that run - which in production reads as "this company has no
 * jobs" rather than as an error, the failure mode nobody reports.
 *
 * This is the closure the checklist names instead of a fault-injection hook in production code: a stubbed
 * transport where one posting's detail throws while its row stays listed. The board must come back with
 * every posting, that one carrying no description and the others carrying theirs.
 *
 * Run: npx tsx scripts/test-eightfold-detail-isolation.ts
 */
import { EightfoldAdapter } from './adapters/eightfold';
import type { SourceConfig } from './types';

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

const HOST = 'acme.eightfold.ai';
const DOMAIN = 'acme.com';
const POSITIONS = [
  { id: 11, name: 'Backend Engineer', locations: ['Pune'], department: 'Engineering', postedTs: 1735689600, positionUrl: '/careers/job/11' },
  { id: 12, name: 'Data Engineer', locations: ['Pune'], department: 'Data', postedTs: 1735689600, positionUrl: '/careers/job/12' },
  { id: 13, name: 'Platform Engineer', locations: ['Remote'], department: 'Platform', postedTs: 1735689600, positionUrl: '/careers/job/13' },
];
/** The posting whose detail endpoint fails. Its row stays listed, which is the whole point. */
const FAILING_ID = '12';
const BODY = 'We build and run the data platform behind every product surface. '.repeat(12);

const source = { id: `eightfold-${HOST}`, type: 'eightfold', target: `${HOST}:${DOMAIN}`, name: 'Acme (Eightfold)' } as unknown as SourceConfig;

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

async function main() {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    if (url.includes('/robots.txt')) return new Response('User-agent: *\nAllow: /\n', { status: 200 });
    if (url.includes('/api/pcsx/search')) {
      return jsonResponse({ status: 200, data: { positions: POSITIONS, count: POSITIONS.length } });
    }
    if (url.includes('/api/pcsx/position_details')) {
      const id = new URL(url).searchParams.get('position_id') || '';
      if (id === FAILING_ID) return jsonResponse({ error: 'upstream failure' }, 500);
      return jsonResponse({ data: { jobDescription: `<p>${BODY}</p>` } });
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;

  let jobs: Awaited<ReturnType<EightfoldAdapter['fetchJobs']>> = [];
  let threw: unknown = null;
  try {
    jobs = await new EightfoldAdapter().fetchJobs(source);
  } catch (error) {
    threw = error;
  }
  globalThis.fetch = originalFetch;

  check('one posting whose detail throws does not fail the board', threw === null);
  check('every posting stays on the board', jobs.length === POSITIONS.length);

  const failedRow = jobs.find((j) => String(j.source_job_id).endsWith(`-${FAILING_ID}`));
  const okRows = jobs.filter((j) => !String(j.source_job_id).endsWith(`-${FAILING_ID}`));

  check('the posting whose detail failed is still listed', Boolean(failedRow));
  check('that posting carries no description rather than a fabricated one', failedRow?.description === null);
  check('the other postings keep their real description', okRows.every((j) => String(j.description || '').includes('data platform')));
  check('the failing detail was actually requested', calls.some((u) => u.includes(`position_id=${FAILING_ID}`)));

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  globalThis.fetch = originalFetch;
  console.error(error);
  process.exit(1);
});
