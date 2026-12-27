/**
 * Row 182: on eightfold, one posting's detail fetch must not abort the tenant's whole board.
 *
 * The shape of the bug: a per-posting request that throws, and a board loop with no catch around it, turns one
 * bad posting into a silently emptier corpus for that tenant - the run reports a source-level failure and the
 * other postings never land. The row asks which of the two cases this adapter is in, and this file is the proof
 * that it stays contained: the detail fetch is stubbed to throw for exactly one posting while that posting stays
 * listed, and the rest of the board still lands.
 *
 * The stub is the whole mechanism. There is no switch in production code that can make a posting fail on
 * demand: a switch that can break one posting can break a paying reader's board, which is worse than the row.
 *
 * Offline: fetch is stubbed, no network, no database.
 * Run: npx tsx scripts/test-eightfold-adapter.ts
 */
import { EightfoldAdapter } from './adapters/eightfold';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const HOST = 'acme.eightfold.ai';
const DOMAIN = 'acme.com';

const positions = [1, 2, 3, 4].map((id) => ({
  id,
  name: `Engineer ${id}`,
  locations: ['Bengaluru, India'],
  workLocationOption: 'onsite',
  postedTs: 1766000000,
  positionUrl: `/careers/job/${id}`,
}));

const LIST_URL = `/api/pcsx/search`;
const detailId = (url: string) => /position_id=([^&]+)/.exec(url)?.[1] ?? null;

/**
 * Stub the network. The list answers with four postings; each posting's detail answers with a body, except the
 * one named in `failId`, whose detail throws exactly as a network error would.
 */
function stubFetch(failId: string, mode: 'throw' | 'empty' | 'none' = 'throw') {
  const seen: string[] = [];
  globalThis.fetch = (async (input: any) => {
    const url = String(typeof input === 'string' ? input : input.url ?? input);
    seen.push(url);
    if (url.includes('robots.txt')) {
      return new Response('User-agent: *\nAllow: /', { status: 200, headers: { 'Content-Type': 'text/plain' } });
    }
    if (url.includes(LIST_URL)) {
      return new Response(JSON.stringify({ status: 200, data: { positions, count: positions.length } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.includes('/api/pcsx/position_details')) {
      const id = detailId(url);
      if (id === failId) {
        if (mode === 'throw') throw new Error('eightfold detail: connection reset');
        if (mode === 'empty') {
          // A 200 that carries no description at all: the same miss, from a different direction.
          return new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
      return new Response(JSON.stringify({ data: { jobDescription: `<p>Body for posting ${id} with enough text to count as a real description.</p>` } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { seen };
}

async function fetchBoard(failId: string, mode: 'throw' | 'empty' | 'none' = 'throw') {
  const { seen } = stubFetch(failId, mode);
  const source: any = { id: `eightfold-${HOST}`, name: 'Acme (Eightfold)', type: 'eightfold', target: `${HOST}:${DOMAIN}`, enabled: true };
  const jobs = await new EightfoldAdapter().fetchJobs(source, { timeoutMs: 20000 } as any);
  return { jobs, seen };
}

(async () => {
  // 1. One posting's detail throws: the board must still land, in full.
  {
    const { jobs } = await fetchBoard('2', 'throw');
    check('a detail error for one posting does not reject the board', Array.isArray(jobs), jobs);
    check('every listed posting still lands', jobs.length === 4, jobs.map((j: any) => j.source_job_id));
    const failedRow = jobs.find((j: any) => j.source_job_id === 'acme-2');
    check('the posting whose detail threw is written with no description', failedRow != null && failedRow.description === null, failedRow?.description);
    const others = jobs.filter((j: any) => j.source_job_id !== 'acme-2');
    check('the other postings keep their bodies', others.every((j: any) => typeof j.description === 'string' && j.description.length > 20), others.map((j: any) => [j.source_job_id, j.description?.length]));
  }

  // 2. The same miss from the other direction: a detail that answers 200 with no body.
  {
    const { jobs } = await fetchBoard('3', 'empty');
    check('a detail that answers without a body does not reject the board', jobs.length === 4, jobs.length);
    check('that posting is written with no description', jobs.find((j: any) => j.source_job_id === 'acme-3')?.description === null);
    check('the rest of the board still carries bodies', jobs.filter((j: any) => j.source_job_id !== 'acme-3').every((j: any) => typeof j.description === 'string'));
  }

  // 3. No failures at all: the control, so the cells above are not passing because every body is null.
  {
    const { jobs } = await fetchBoard('none', 'throw');
    check('with no failing detail, every posting carries a body', jobs.length === 4 && jobs.every((j: any) => typeof j.description === 'string' && j.description.length > 20), jobs.map((j: any) => [j.source_job_id, j.description?.length]));
  }

  // 4. The containment is in the adapter, not in a caller: one detail request per posting, each inside its own
  //    try. This is a source-static cell so the catch cannot be removed while the tests still pass on a stubbed
  //    fetch that happens to resolve.
  {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'adapters', 'eightfold.ts'), 'utf8');
    check('the detail request sits inside a try/catch of its own',
      /try \{\s*const detail = await politeFetchJson[\s\S]{0,600}?\} catch \{\s*description = null;\s*\}/.test(src));
    check('the detail request is per posting, not batched into one Promise.all',
      !/Promise\.all\([^)]*position_details/.test(src));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
