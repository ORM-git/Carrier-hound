/**
 * Greenhouse posted_at must not move on re-crawl. The boards API `updated_at` is a last-modified time, so the adapter
 * must not use it as posted_at; `first_published` is the posting date. No DB, no network (fetch is stubbed).
 * Run: npx tsx scripts/test-greenhouse-posted-at.ts
 */
import { GreenhouseAdapter } from './adapters/greenhouse';

let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) console.log(`PASS ${name}`);
  else { failed++; console.log(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const FIRST = '2026-10-01T09:00:00.000Z';

async function crawl(updatedAt: string) {
  const jobs = [
    { id: 1, title: 'Engineer', absolute_url: 'https://boards.greenhouse.io/acme/jobs/1', updated_at: updatedAt, first_published: FIRST, content: 'x' },
    { id: 2, title: 'Designer', absolute_url: 'https://boards.greenhouse.io/acme/jobs/2', updated_at: updatedAt, content: 'x' },
  ];
  globalThis.fetch = (async (input: any) => {
    const url = String(typeof input === 'string' ? input : input.url ?? input);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /');
    return new Response(JSON.stringify({ jobs, meta: { total: jobs.length } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return new GreenhouseAdapter().fetchJobs({ id: 'acme', name: 'Acme (Greenhouse)', type: 'greenhouse', target: 'acme', enabled: true } as any);
}

(async () => {
  const first = await crawl('2026-10-02T00:00:00.000Z');
  const later = await crawl('2026-12-10T00:00:00.000Z');
  check('two jobs returned per crawl', first.length === 2 && later.length === 2, [first.length, later.length]);
  check('posted_at is first_published', first[0].posted_at === FIRST, first[0].posted_at);
  check('posted_at is unchanged by a later updated_at (re-crawl)', later[0].posted_at === first[0].posted_at, [first[0].posted_at, later[0].posted_at]);
  check('no first_published: posted_at is null, not updated_at (update path then omits it)', first[1].posted_at == null && later[1].posted_at == null, [first[1].posted_at, later[1].posted_at]);
  if (failed) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
