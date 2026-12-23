/**
 * BambooHR's detail pass: which postings a board pays a request for, and in what order.
 *
 * The list endpoint carries no description at all, so every body is one request per posting at
 * /careers/{id}/detail. That makes this adapter the one where the fetch decision is the whole cost, and it was the
 * adapter with no adapter-level assertion at all - the gap that would have let it keep the old behaviour while the
 * shared rules said otherwise (23 Dec 2026).
 *
 * What is asserted: a board with one unseen posting and one stored row whose body is a stub fetches BOTH, unseen
 * first, and a stored row with a real body is not fetched at all. The stub rules themselves live in
 * scripts/test-detail-fetch-order.ts; this is the adapter walking its listing in that order.
 *
 * Fixtures are trimmed copies of the /careers/list row shape (id, jobOpeningName, location, atsLocation, locationType).
 * Run: npx tsx scripts/test-bamboohr-adapter.ts
 */
import assert from 'node:assert/strict';
import { BambooHRAdapter } from './adapters/bamboohr';

const LIST = JSON.stringify({
  meta: { totalCount: 3 },
  result: [
    { id: '11', jobOpeningName: 'Cabinet Installer - Nashville', location: { city: 'Nashville', state: 'Tennessee' }, atsLocation: { country: null, state: null, city: null }, isRemote: null, locationType: '0' },
    { id: '22', jobOpeningName: 'Sales & Design Consultant - Huntsville', location: { city: null, state: null }, atsLocation: { country: 'United States', state: 'Alabama', city: 'Huntsville' }, isRemote: null, locationType: '1' },
    { id: '33', jobOpeningName: 'Warehouse Associate', location: { city: 'Nashville', state: 'Tennessee' }, atsLocation: { country: null, state: null, city: null }, isRemote: null, locationType: '0' },
  ],
});

const body = (n: number) => '<p>' + 'A'.repeat(n) + '</p>';
const DETAIL: Record<string, string> = {
  // The unseen posting: a real body.
  11: JSON.stringify({ result: { jobOpening: { description: body(900), datePosted: '2026-12-01' } } }),
  // The stored stub: fetched again, and this is the response that replaces it.
  22: JSON.stringify({ result: { jobOpening: { description: body(1200), datePosted: '2026-11-20' } } }),
  // The stored row with a real body: never requested.
  33: JSON.stringify({ result: { jobOpening: { description: body(800), datePosted: '2026-10-05' } } }),
};

const detailCalls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /', { status: 200 });
  if (u.endsWith('/careers/list')) return new Response(LIST, { status: 200 });
  const m = u.match(/\/careers\/(\d+)\/detail$/);
  if (m) {
    detailCalls.push(u);
    return new Response(DETAIL[m[1]] ?? JSON.stringify({ result: { jobOpening: { description: null } } }), { status: 200 });
  }
  throw new Error(`unexpected request ${u}`);
}) as typeof fetch;

const source = { id: 'x', name: 'Acme (BambooHR)', type: 'bamboohr' as any, target: 'acme', enabled: true };

(async () => {
  try {
    // Every posting unseen: all three bodies cost a request, which is the adapter's baseline behaviour.
    const cold = await new BambooHRAdapter().fetchJobs(source as any, { report: { pages: [] as any[], reportedTotal: null } } as any);
    assert.equal(cold.length, 3, 'three postings parsed from the list');
    assert.equal(detailCalls.length, 3, 'a board with no stored rows fetches every body');

    // Now two of the three are stored: one with a real body, one with a stub.
    detailCalls.length = 0;
    const known = new Map<string, any>([
      ['acme-22', { description: 'short' }],            // stored stub: work for this pass
      ['acme-33', { description: 'B'.repeat(900) }],    // stored body: reuse, no request
    ]);
    const warm = await new BambooHRAdapter().fetchJobs(source as any, { knownJobs: known } as any);

    assert.equal(warm.length, 3, 'the listing is unchanged, only the fetch decision is');
    assert.equal(detailCalls.length, 2, 'the unseen posting and the stored stub are both fetched; the stored body is not');
    assert.ok(detailCalls[0].endsWith('/careers/11/detail'), 'the unseen posting is fetched first, before work on stored rows');
    assert.ok(detailCalls[1].endsWith('/careers/22/detail'), 'then the stored row whose body is a stub');
    assert.ok(!detailCalls.some((u) => u.endsWith('/careers/33/detail')), 'a stored row with a real body is never re-fetched');
    console.log('bamboohr adapter test: all passed');
  } finally {
    globalThis.fetch = realFetch;
  }
})();
