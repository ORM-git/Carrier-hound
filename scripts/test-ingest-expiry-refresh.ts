/**
 * expires_at is extended by every write that says "this job is live now", and this is what says so.
 *
 * Why it exists: jobs.expires_at was written only by the expiry paths (a board drop, cleanup), which stamped
 * it with "now" at the moment of death. Nothing moved it forward when the same posting came back on a later
 * fetch, so on 21 Dec 2026 there were 4,895 active rows past their own expires_at and 4,060 of them had been
 * seen on a board inside the last 48 hours. A column that calls a live, freshly re-fetched job expired is a
 * column no reader can enforce, which is why the cutoff decision has no trustworthy date to stand on.
 *
 * What is asserted here is behaviour, not code shape: run 1 writes into an empty fixture database, run 2
 * re-fetches the same postings later, and the stored expires_at is read back out of the fixture. A run that
 * only re-reads the rows without rewriting them (the unchanged path) still has to move the date, because that
 * is the case production is in: most rows a fetch sees are unchanged and are heartbeated, not rewritten.
 *
 * Offline only: no database, no network. The fake REST server models payload semantics only (POST inserts the
 * row it is sent, PATCH assigns the body it is sent, GET returns stored rows), so the assertions are about
 * what the ingest writes and what a store of those writes would hold afterwards.
 *
 * Run: npx tsx scripts/test-ingest-expiry-refresh.ts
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
const EXPIRY_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

interface RequestLog {
  method: string;
  path: string;
  query: string;
  body: any;
}

async function child() {
  const root = process.env.CM_EXPIRY_DIR!;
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
        const row = { id: `row-${item.source_job_id}`, ...item };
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-expiry-refresh-'));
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
    const seed = (rows: any[]) => fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify(rows));
    const run = () => {
      fs.rmSync(path.join(root, 'requests.json'), { force: true });
      const proc = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--fixture-child'], {
        cwd: path.join(here, '..'),
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, CM_EXPIRY_DIR: root },
      });
      assert.equal(proc.error, undefined, String(proc.error));
      assert.equal(proc.status, 0, `ingest exited ${proc.status}: ${proc.stdout}\n${proc.stderr}`);
      const requests: RequestLog[] = JSON.parse(fs.readFileSync(path.join(root, 'requests.json'), 'utf8'));
      const rows: any[] = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
      const writes = requests.filter((r) => r.path === '/rest/v1/jobs' && r.method !== 'GET');
      return { proc, requests, rows, writes };
    };
    const expiryOf = (rows: any[]) => rows.map((r) => ({ id: r.source_job_id, at: r.expires_at, expiresAtMs: Date.parse(r.expires_at) }));

    // Run 1: an empty fixture database, so the POST bodies become the stored rows.
    seed([]);
    const first = run();
    const inserted = first.writes.filter((r) => r.method === 'POST').flatMap((r) => (Array.isArray(r.body) ? r.body : [r.body]));
    check('run 1 inserts every posting', () => assert.equal(inserted.length, JOBS));
    check('a job is inserted with an expiry JOB_EXPIRY_DAYS ahead of the fetch, not with none', () => {
      const stored = expiryOf(first.rows);
      assert.equal(stored.length, JOBS);
      const now = Date.now();
      for (const row of stored) {
        assert.ok(Number.isFinite(row.expiresAtMs), `no expires_at stored for ${row.id}: ${row.at}`);
        const days = (row.expiresAtMs - now) / DAY_MS;
        assert.ok(days > EXPIRY_DAYS - 0.1 && days < EXPIRY_DAYS + 0.1, `${row.id} expires in ${days.toFixed(2)} days`);
      }
    });

    const firstDates = new Map(first.rows.map((r: any) => [r.source_job_id, Date.parse(r.expires_at)]));

    // Run 2: the same postings, already stored exactly as the builder wrote them, fetched later. Their content
    // matches, so they take the heartbeat path - the path most production rows take - and the date must move.
    const second = run();
    check('the second run inserts nothing', () => assert.equal(second.writes.filter((r) => r.method === 'POST').length, 0));
    check('the re-fetch extended expires_at on every stored row', () => {
      const moved = second.rows.filter((r: any) => Date.parse(r.expires_at) > (firstDates.get(r.source_job_id) ?? Infinity));
      assert.equal(moved.length, JOBS, JSON.stringify(expiryOf(second.rows)));
    });
    check('the heartbeat carried the extension, so an unchanged row is still moved forward', () => {
      const patchId = (r: RequestLog): string => new URLSearchParams(r.query).get('id') || '';
      const batched = second.writes.filter((r) => r.method === 'PATCH' && patchId(r).startsWith('in.('));
      assert.equal(batched.length, 1, JSON.stringify(batched));
      assert.ok('expires_at' in (batched[0].body || {}), JSON.stringify(batched[0].body));
      assert.match(String(batched[0].body.expires_at), /^\d{4}-\d{2}-\d{2}T/);
    });

    // Run 3: a row that a board drop or cleanup once expired (is_active false, expires_at in the past) and that the
    // source still lists. The write reactivates it, and its expiry has to be in the future again, not the past date
    // that made it look dead.
    const beforeThird = JSON.parse(fs.readFileSync(path.join(root, 'state.json'), 'utf8'));
    const expiredAt = new Date(Date.now() - 3 * DAY_MS).toISOString();
    const oldSeen = new Date(Date.now() - 2 * DAY_MS).toISOString();
    seed(
      beforeThird.map((r: any) => ({ ...r, is_active: false, status: 'expired', expires_at: expiredAt, last_seen_at: oldSeen }))
    );
    const third = run();
    check('a still-listed job that had expired is live again with an expiry in the future', () => {
      const now = Date.now();
      for (const row of third.rows) {
        assert.equal(row.is_active, true, `${row.source_job_id} not reactivated`);
        assert.equal(row.status, 'active', `${row.source_job_id} status ${row.status}`);
        assert.ok(Number.isFinite(Date.parse(row.expires_at)), `${row.source_job_id} expires_at ${row.expires_at}`);
        assert.ok(Date.parse(row.expires_at) > now, `${row.source_job_id} still expires in the past: ${row.expires_at}`);
      }
    });

    console.log(`${passed} expiry-refresh checks passed. Payload model only, no database or external requests.`);
  } finally {
    if (process.env.KEEP_EXPIRY_FIXTURE) console.log(root);
    else fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv.includes('--fixture-child')) child().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
else main();
