/**
 * The heartbeat is wired into the ingest loop, and this is what says so.
 *
 * Why it exists: change detection skips the full-row write for a row whose content already matches.
 * The only thing keeping such a row alive is the batched last_seen_at touch in the batch loop, and
 * cleanup.ts expires active jobs whose last_seen_at is more than seven days old (and purges at
 * fourteen). If the call is removed from the loop, every other test still passes - they exercise
 * touchUnchangedLastSeen directly - and the production failure is live jobs expiring because a run
 * that saw them did not touch them. So this drives the real scripts/ingest.ts main and asserts the
 * statement it issues, which is the behaviour the expiry rule depends on.
 *
 * How the "unchanged" row is produced without hand-writing forty columns: run 1 writes into an empty
 * fixture database, the POST bodies become the stored rows, and run 2 fetches the same postings.
 * Whatever the row builder sends, the second run sees exactly that back, so the comparison is
 * genuinely equal by construction rather than by a fixture that could drift from the payload.
 *
 * Offline only: no database, no network. The fake REST server models payload semantics only.
 * Run: npx tsx scripts/test-ingest-heartbeat-wiring.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATED_MS = 1760000000000;
const JOBS = 3;

interface RequestLog {
  method: string;
  path: string;
  query: string;
  body: any;
}

async function child() {
  const root = process.env.CM_HEARTBEAT_DIR!;
  const statePath = path.join(root, 'state.json');
  const rows: any[] = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const requests: RequestLog[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  globalThis.fetch = async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    requests.push({ method, path: url.pathname, query: url.search, body });

    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (url.hostname === 'api.lever.co') {
      return reply(
        Array.from({ length: JOBS }, (_, i) => ({
          id: `j${i}`,
          text: 'Engineer',
          hostedUrl: `https://jobs.lever.co/fixture/j${i}`,
          createdAt: DATED_MS,
          descriptionPlain: 'Build things.',
        }))
      );
    }
    if (url.hostname !== 'fixture.supabase.co') throw new Error(`Unexpected network destination ${url.hostname}`);
    const table = url.pathname.replace('/rest/v1/', '');

    // Schema probes: every optional column and table exists.
    if (method === 'GET' && url.searchParams.has('limit')) return reply([]);
    if (table === 'companies') {
      if (method === 'POST') return reply([{ id: 'company-fixture' }], 201);
      return reply([{ id: 'company-fixture', name: 'Fixture', slug: 'fixture' }]);
    }
    if (table === 'job_descriptions') {
      if (method === 'POST') return reply(null, 201);
      return reply([]);
    }
    if (table.startsWith('rpc/')) return reply(null);
    if (table !== 'jobs') return reply({ code: '42P01', message: 'fixture table absent' }, 404);

    if (method === 'GET') {
      const entry = [...url.searchParams.entries()].find(([k]) => k === 'source' || k === 'source_id');
      if (!entry) throw new Error('Unexpected identity lookup: no identity filter');
      const [col, eq] = entry;
      const ids = (url.searchParams.get('source_job_id') || '')
        .slice(4, -1)
        .split(',')
        .map((id) => id.replace(/^"|"$/g, ''));
      // Return the stored row as PostgREST would: every requested column, from the row's own values.
      return reply(rows.filter((r) => r[col] === eq.slice(3) && ids.includes(r.source_job_id)));
    }
    if (method === 'PATCH') {
      const idParam = url.searchParams.get('id') || '';
      const ids = idParam.startsWith('in.(')
        ? idParam.slice(4, -1).split(',').map((v) => v.replace(/^"|"$/g, ''))
        : [idParam.slice(3)];
      for (const row of rows.filter((r) => ids.includes(r.id))) Object.assign(row, body);
      return reply(null);
    }
    if (method === 'POST') {
      const incoming = Array.isArray(body) ? body : [body];
      const out = incoming.map((item: any) => {
        const existing = rows.find((r) => r.source_job_id === item.source_job_id);
        if (existing) throw new Error(`Fixture duplicate insert ${item.source_job_id}`);
        const row = { id: `row-${item.source_job_id}`, last_seen_at: '2026-01-01T00:00:00.000Z', ...item };
        rows.push(row);
        return { id: row.id, source_job_id: row.source_job_id };
      });
      return reply(out, 201);
    }
    throw new Error(`Unexpected fixture method ${method}`);
  };

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-not-a-real-key';
  process.env.SUPABASE_SERVICE_KEY = 'fixture-not-a-real-key';
  process.argv = [
    process.execPath,
    path.join(here, 'ingest.ts'),
    '--config',
    path.join(root, 'sources.json'),
    '--skip-cleanup',
    '--per-source',
    String(JOBS),
  ];
  process.on('exit', () => {
    fs.writeFileSync(statePath, JSON.stringify(rows));
    fs.writeFileSync(path.join(root, 'requests.json'), JSON.stringify(requests));
  });
  await import('./ingest');
}

function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-heartbeat-wiring-'));
  let passed = 0;
  const check = (name: string, fn: () => void) => {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  };
  try {
    fs.writeFileSync(
      path.join(root, 'sources.json'),
      JSON.stringify([{ id: 'fixture', name: 'Fixture', type: 'lever', target: 'fixture', enabled: true }])
    );
    const run = () => {
      fs.rmSync(path.join(root, 'requests.json'), { force: true });
      const proc = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--fixture-child'], {
        cwd: path.join(here, '..'),
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, CM_HEARTBEAT_DIR: root },
      });
      assert.equal(proc.error, undefined, String(proc.error));
      assert.equal(proc.status, 0, `ingest exited ${proc.status}: ${proc.stdout}\n${proc.stderr}`);
      const requests: RequestLog[] = JSON.parse(fs.readFileSync(path.join(root, 'requests.json'), 'utf8'));
      const rows = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
      const writes = requests.filter((r) => r.path === '/rest/v1/jobs' && r.method !== 'GET');
      return { proc, requests, rows, writes };
    };

    // Run 1: an empty fixture database, so the POST bodies become the stored rows.
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify([]));
    const first = run();
    const inserted = first.writes.filter((r) => r.method === 'POST').flatMap((r) => (Array.isArray(r.body) ? r.body : [r.body]));
    check('run 1 inserts every posting', () => assert.equal(inserted.length, JOBS));

    // Run 2: the same postings, already stored byte for byte as the builder wrote them.
    const second = run();
    // postgrest-js URL-encodes the in.(...) list, so read the filter through URLSearchParams.
    const patchId = (r: RequestLog): string => new URLSearchParams(r.query).get('id') || '';
    const patches = second.writes.filter((r) => r.method === 'PATCH');
    const rowPatches = patches.filter((r) => patchId(r).startsWith('eq.'));
    const batchedPatches = patches.filter((r) => patchId(r).startsWith('in.('));

    check('the second run inserts nothing', () => assert.equal(second.writes.filter((r) => r.method === 'POST').length, 0));
    check('an unchanged row is not rewritten', () => assert.equal(rowPatches.length, 0, rowPatches));
    check('the unchanged rows are heartbeated in one batched statement', () => {
      assert.equal(batchedPatches.length, 1, batchedPatches);
      // last_seen_at is the heartbeat; expires_at rides with it so a re-fetched posting's expiry moves forward
      // (scripts/test-ingest-expiry-refresh.ts proves the stored date moves).
      assert.equal(
        batchedPatches[0].body && Object.keys(batchedPatches[0].body).sort().join(),
        'expires_at,last_seen_at',
        batchedPatches[0].body
      );
    });
    check('the heartbeat covers every row the run saw', () => {
      const ids = patchId(batchedPatches[0]).slice('in.('.length, -1).split(',');
      assert.equal(ids.length, JOBS, ids);
    });
    check('the heartbeat advanced last_seen_at on every stored row', () => {
      const stale = second.rows.filter((r: any) => !r.last_seen_at || r.last_seen_at === '2026-01-01T00:00:00.000Z');
      assert.equal(stale.length, 0, stale.map((r: any) => r.source_job_id));
    });
    check('the run reported the rows as unchanged, not as writes', () => {
      assert.match(second.proc.stdout, /Total Unchanged:\s+3/);
      assert.match(second.proc.stdout, /Total Written:\s+0/);
    });

    console.log(`${passed} heartbeat wiring checks passed. Payload model only, no database or external requests.`);
  } finally {
    if (process.env.KEEP_HEARTBEAT_FIXTURE) console.log(root);
    else fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv.includes('--fixture-child')) child().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
else main();
