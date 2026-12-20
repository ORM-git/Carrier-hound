/**
 * SmartRecruiters detail budget: a board must finish inside its per-source timeout instead of being
 * killed with zero rows, and it must never refetch a detail the pipeline already holds.
 * Run: npx tsx scripts/test-smartrecruiters-detail-budget.ts
 */
import { SmartRecruitersAdapter } from './adapters/smartrecruiters';
import type { FetchContext, KnownJob } from './adapters/types';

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

const SLUG = 'acmecorp';
const POSTINGS = ['101', '102', '103'];

const listBodyFor = (postings: string[]) => ({
  totalFound: postings.length,
  offset: 0,
  limit: 100,
  content: postings.map((id) => ({
    id,
    name: `Role ${id}`,
    releasedDate: '2026-12-01T00:00:00Z',
    location: { city: 'Pune', country: 'in' },
    department: { label: 'Engineering' },
    typeOfEmployment: { label: 'Full-time' },
  })),
});

const detailBody = (id: string) => ({
  id,
  postingUrl: `https://jobs.smartrecruiters.com/${SLUG}/${id}`,
  applyUrl: `https://jobs.smartrecruiters.com/${SLUG}/${id}/apply`,
  jobAd: { sections: { jobDescription: { text: `Detailed description for ${id}` } } },
  compensation: { min: 100000, max: 150000, currency: 'USD', period: 'YEARLY' },
});

const originalFetch = globalThis.fetch;
let detailRequests = 0;
let currentPostings: string[] = POSTINGS;

function installFetch(postings: string[] = POSTINGS) {
  detailRequests = 0;
  currentPostings = postings;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes('robots.txt')) {
      return new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    const detail = /\/postings\/([^/?]+)$/.exec(url);
    if (detail) {
      detailRequests++;
      return new Response(JSON.stringify(detailBody(detail[1])), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(listBodyFor(currentPostings)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

const source = { id: `smartrecruiters-${SLUG}`, type: 'smartrecruiters', target: SLUG, name: 'Acme (SmartRecruiters)' } as never;

function stored(overrides: Partial<KnownJob> = {}): KnownJob {
  return {
    description: 'Stored description from the last run',
    salary_min: 90000,
    salary_max: 120000,
    currency: 'EUR',
    salary_period: 'yearly',
    salary_text: 'EUR 90,000 - 120,000',
    ...overrides,
  };
}

async function main() {
  const adapter = new SmartRecruitersAdapter();

  // 1. A detail we already hold is not fetched again.
  installFetch();
  const knownJobs = new Map<string, KnownJob>();
  for (const id of POSTINGS) knownJobs.set(`${SLUG}-${id}`, stored());
  const reused = await adapter.fetchJobs(source, { timeoutMs: 60_000, knownJobs });
  check('reuse: no detail requests at all', detailRequests === 0);
  check('reuse: every posting still comes back', reused.length === 3);
  check(
    'reuse: the stored description is kept, not replaced by the list stub',
    reused.every((j) => j.description === 'Stored description from the last run')
  );
  check('reuse: the stored salary is kept', reused.every((j) => j.salary_min === 90000 && j.currency === 'EUR'));
  check('reuse: the stored period is carried', reused.every((j) => j.salary_period === 'yearly'));
  check(
    'reuse: a reused row never claims the source stated its period',
    reused.every((j) => j.salary_period_stated === false)
  );

  // 2. A board that runs out of budget returns the rows it already has.
  installFetch();
  let clock = 0;
  const tickingNow = () => {
    clock += 15_000;
    return clock;
  };
  const deferred = await adapter.fetchJobs(source, { timeoutMs: 60_000, now: tickingNow });
  check('deadline: the board still returns every posting', deferred.length === 3);
  check('deadline: some detail fetches happen before the deadline', detailRequests >= 1);
  check('deadline: not every detail is fetched', detailRequests < POSTINGS.length);
  // A row the deadline left without a detail carries NO body. It used to be written as
  // "<title> at <company>", which passed every downstream "has a body" check and so was never fetched
  // again: 30,279 active rows were in exactly that state on 20 Dec 2026. No body is the honest state,
  // and the reuse check treats it as unfetched, so the next run picks the row up.
  //
  // Rows fetched BEFORE the deadline keep their real body - the two assertions above say at least one
  // detail happened and not all of them did - so the invariant is "never a stub, null when there is no
  // detail", not "null everywhere".
  check(
    'deadline: a row with no detail carries no description, and no row carries a stub',
    deferred.every((j) => j.description === null || String(j.description).includes('Detailed description'))
  );
  check(
    'deadline: at least one row was deferred, so at least one carries no description',
    deferred.some((j) => j.description === null)
  );

  // 3. Without a context the adapter behaves exactly as before: one detail per posting.
  //    Its own board, so the in-process detail cache from case 2 cannot stand in for the fetches.
  const PLAIN = 'gammacorp';
  installFetch(POSTINGS);
  const plainSource = { id: `smartrecruiters-${PLAIN}`, type: 'smartrecruiters', target: PLAIN, name: 'Gamma (SmartRecruiters)' } as never;
  const plain = await adapter.fetchJobs(plainSource);
  check('no context: a detail per posting, as before', detailRequests === POSTINGS.length);
  check(
    'no context: descriptions come from the detail payload',
    plain.every((j) => String(j.description).includes('Detailed description'))
  );
  check('no context: salary comes from the detail payload', plain.every((j) => j.salary_min === 100000));

  // 4. A stored row with no description is not treated as "already have it".
  //    A different board, because the adapter's in-process detail cache would otherwise serve case 3's fetches.
  const FRESH = 'betacorp';
  installFetch(POSTINGS);
  const emptyKnown = new Map<string, KnownJob>();
  for (const id of POSTINGS) emptyKnown.set(`${FRESH}-${id}`, stored({ description: null }));
  const freshSource = { id: `smartrecruiters-${FRESH}`, type: 'smartrecruiters', target: FRESH, name: 'Beta (SmartRecruiters)' } as never;
  const refetched = await adapter.fetchJobs(freshSource, { timeoutMs: 60_000, knownJobs: emptyKnown });
  check('a stored row without a description is refetched', detailRequests === POSTINGS.length);
  check('refetched rows carry the fresh description', refetched.every((j) => String(j.description).includes('Detailed description')));

  // 5. A stored row whose description is only the list stub is not "already fetched": otherwise a
  //    posting deferred by the deadline would never get its real description.
  const DELTA = 'deltacorp';
  installFetch(POSTINGS);
  const stubKnown = new Map<string, KnownJob>();
  for (const id of POSTINGS) stubKnown.set(`${DELTA}-${id}`, stored({ description: `Role ${id} at Delta` }));
  const deltaSource = { id: `smartrecruiters-${DELTA}`, type: 'smartrecruiters', target: DELTA, name: 'Delta (SmartRecruiters)' } as never;
  const fromStub = await adapter.fetchJobs(deltaSource, { timeoutMs: 60_000, knownJobs: stubKnown });
  check('a stored list stub does not count as a fetched detail', detailRequests === POSTINGS.length);
  check(
    'a stub row is replaced by the real description',
    fromStub.every((j) => String(j.description).includes('Detailed description'))
  );

  globalThis.fetch = originalFetch;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error) => {
  globalThis.fetch = originalFetch;
  console.error(error);
  process.exit(1);
});
