/**
 * What one board costs in database round trips, measured rather than inferred.
 *
 * Why this suite exists (23 Dec 2026). The design review put the fixed cost at 2.9 s per board and called it "about 12
 * sequential round trips at 250 ms", and said plainly that it was an inference from timings. It was, and the first
 * trace I ran on it said 8 - which was also wrong, because the fixture answered a company prefetch with a different
 * slug than the one asked for, so the per-board fallback fired for a request production never makes, and it answered
 * job_descriptions with nothing, so the description write fired when production would have skipped it. A measurement
 * harness that models the wrong database produces a wrong number with a straight face.
 *
 * So this file runs the real ingest as a child against a fake Supabase and a fake Lever board, and asserts the number
 * of requests a board costs. The fake answers the way a real database does where it matters: it echoes the slug it was
 * asked for, it stores the bodies it is given and returns them on the next visit, and it records every request.
 *
 * What it asserts is the DELTA between a one-board run and a two-board run, not an absolute count, because the
 * per-run startup (about 34 requests, mostly single-column schema probes) is not what a board costs and moves whenever
 * a probe is added. Wall time is not asserted at all: it is this machine's, and the number that matters is the request
 * count, which is what the wall time is made of.
 *
 * Run: npx tsx scripts/test-ingest-board-round-trips.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const JOBS = 3;
const LATENCY = Number(process.env.TRACE_LATENCY_MS || '0');
const started = Date.now();
type Req = { t: number; ms: number; method: string; path: string; query: string };
const requests: Req[] = [];
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function child() {
  const root = process.env.CM_TRACE_DIR!;
  const statePath = path.join(root, 'state.json');
  const rows: any[] = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const descs = new Map<string, string>();
  for (const r of rows) if (r.__desc) descs.set(r.id, r.__desc);

  globalThis.fetch = async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : (input.url ?? String(input)));
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nAllow: /');
    if (url.hostname === 'api.lever.co') {
      return reply(
        Array.from({ length: JOBS }, (_, i) => ({
          id: `j${i}`, text: 'Engineer', hostedUrl: `https://jobs.lever.co/fixture/j${i}`,
          createdAt: 1760000000000, descriptionPlain: 'Build things.',
        }))
      );
    }
    if (url.hostname !== 'fixture.supabase.co') throw new Error(`Unexpected destination ${url.hostname}`);
    const t0 = Date.now();
    if (LATENCY > 0) await new Promise((r) => setTimeout(r, LATENCY));
    const table = url.pathname.replace('/rest/v1/', '');
    const record = () => requests.push({ t: t0 - started, ms: Date.now() - t0, method, path: table, query: url.search.slice(0, 120) });

    if (table.startsWith('rpc/')) { record(); return reply(null); }
    if (method === 'GET') {
      record();
      if (table === 'jobs') {
        // The preload asks by source_id; the schema probes ask with limit=1 and nothing else.
        if (url.searchParams.has('source_id')) return reply(rows);
        return reply([]);
      }
      if (table === 'companies') {
        // Echo the slug that was asked for. A fake that answers with a different slug makes the prefetch miss and the
        // per-board fallback fire, which is a request production never makes - and it inflated this trace by one.
        const wanted = (url.searchParams.get('slug') || '').replace(/^in\.\(/, '').replace(/\)$/, '').replace(/^eq\./, '').split(',').filter(Boolean);
        return reply(wanted.map((slug) => ({ id: `company-${slug}`, name: 'Fixture', slug, canonical_domain: null, category: null, logo_url: null, domain: null })));
      }
      if (table === 'job_descriptions') {
        // The stored bodies: without these every unchanged row looks like it needs one, and the run pays a write the
        // production preload would have avoided.
        const inParam = url.searchParams.get('job_id') || '';
        const wanted = inParam.replace(/^in\.\(/, '').replace(/\)$/, '').split(',').filter(Boolean);
        const out = [...descs.entries()].filter(([jobId]) => wanted.length === 0 || wanted.includes(jobId)).map(([job_id, description_text]) => ({ job_id, description_text }));
        return reply(out);
      }
      return reply([]);
    }
    record();
    if ((method === 'POST' || method === 'PATCH') && table === 'job_descriptions') {
      const incoming = Array.isArray(body) ? body : [body];
      for (const item of incoming) if (item?.job_id) descs.set(String(item.job_id), String(item.description_text ?? ''));
      console.error('DESC_WRITE ' + JSON.stringify(incoming.map((i: any) => Object.keys(i))));
      return reply(null, method === 'POST' ? 201 : 204);
    }
    if (method === 'POST' && table === 'jobs') {
      const incoming = Array.isArray(body) ? body : [body];
      const out = incoming.map((item: any) => {
        const row = { id: `row-${item.source_job_id}`, ...item };
        if (!rows.some((r) => r.source_job_id === row.source_job_id)) rows.push(row);
        return { id: row.id, source_job_id: row.source_job_id };
      });
      return reply(out, 201);
    }
    return reply(null, method === 'POST' ? 201 : 204);
  };

  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.SUPABASE_URL = 'https://fixture.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture-not-a-real-key';
  process.env.SUPABASE_SERVICE_KEY = 'fixture-not-a-real-key';
  process.argv = [process.execPath, path.join(here, 'ingest.ts'), '--config', path.join(root, 'sources.json'), '--skip-cleanup', '--concurrency', '1', '--per-source', String(JOBS)];
  process.on('exit', () => {
    fs.writeFileSync(statePath, JSON.stringify(rows.map((r) => ({ ...r, __desc: descs.get(r.id) ?? null }))));
    fs.writeFileSync(path.join(root, 'requests.json'), JSON.stringify(requests));
  });
  await import('./ingest');
}

function runOnce(root: string) {
  fs.rmSync(path.join(root, 'requests.json'), { force: true });
  const t0 = Date.now();
  const proc = spawnSync(process.execPath, ['--import', 'tsx', fileURLToPath(import.meta.url), '--trace-child'], {
    cwd: path.join(here, '..'), encoding: 'utf8', timeout: 120000,
    env: { ...process.env, CM_TRACE_DIR: root, TRACE_LATENCY_MS: String(LATENCY) },
  });
  const wall = Date.now() - t0;
  const reqs: Req[] = JSON.parse(fs.readFileSync(path.join(root, 'requests.json'), 'utf8'));
  return { status: proc.status, wall, reqs, out: proc.stdout + proc.stderr };
}

const PER_BOARD_REQUESTS = 5;

function warmRun(boards: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-round-trips-'));
  try {
    fs.writeFileSync(
      path.join(root, 'sources.json'),
      JSON.stringify(Array.from({ length: boards }, (_, i) => ({ id: `fixture${i}`, name: `Fixture ${i}`, type: 'lever', target: `fixture${i}`, enabled: true })))
    );
    fs.writeFileSync(path.join(root, 'state.json'), JSON.stringify([]));
    const cold = runOnce(root); // inserts every row
    assert.equal(cold.status, 0, `the cold run must succeed before a warm one means anything: ${cold.out}`);
    const warm = runOnce(root); // every row already stored: the unchanged board
    assert.equal(warm.status, 0, `the warm run must succeed: ${warm.out}`);
    return warm.reqs.filter((q) => q.path !== '');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv.includes('--trace-child')) {
  child().catch((e) => { console.error(e); process.exitCode = 1; });
} else {
  const one = warmRun(1);
  const two = warmRun(2);
  const delta = two.length - one.length;
  assert.equal(
    delta,
    PER_BOARD_REQUESTS,
    `one board costs ${delta} round trips, expected ${PER_BOARD_REQUESTS}. A rise is a new round trip in the per-board path; ` +
      `a fall is a merge worth keeping and this number should follow it. Requests: ${two.map((q) => q.path).join(', ')}`
  );
  // The steady state must not include the legacy identity read: the canonical pass answered for every row, so a second
  // read of the same table for the same jobs is the round trip this suite exists to keep out.
  // What the second board added: the two-board run's requests with the one-board run's taken out one for one. This was
  // the last N requests of the run, which is the board's own only while nothing at the end of a run changes length.
  const same = (a: Req, b: Req) => a.method === b.method && a.path === b.path && a.query === b.query;
  const perBoard = [...two];
  for (const q of one) {
    const at = perBoard.findIndex((p) => same(p, q));
    if (at !== -1) perBoard.splice(at, 1);
  }
  assert.ok(
    !perBoard.some((q) => q.path === 'jobs' && /source=eq\./.test(q.query)),
    'the legacy identity read is back: a board whose rows are all canonical paid a second read for the same jobs'
  );
  assert.ok(
    perBoard.some((q) => q.path === 'jobs' && /source_id=eq\./.test(q.query)),
    'the canonical identity read is missing, so this run did not exercise the path it claims to measure'
  );
  console.log(`${PER_BOARD_REQUESTS} round trips per unchanged board (${one.length} for one board, ${two.length} for two). Requests counted, wall time not asserted.`);
}
