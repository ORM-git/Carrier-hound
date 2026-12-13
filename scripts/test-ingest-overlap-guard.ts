/**
 * The ingest overlap guard's decision table, driven against BOTH artefacts.
 *
 * The point of this file is not that a function agrees with itself. It is that the program the workflow actually
 * runs - scripts/lib/ingest-overlap-guard.jq - is driven over the same cases as the TypeScript function, and that
 * the two agree word for word on every one. A test that only exercised the TypeScript copy would go green while the
 * workflow ran something else, which is the shape of failure this file exists to prevent.
 *
 * Offline only: no database, no network. jq is required (the workflow already depends on it).
 * Run: npx tsx scripts/test-ingest-overlap-guard.ts
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decideOverlap, type GuardRun } from './lib/ingest-overlap-guard';

const here = path.dirname(fileURLToPath(import.meta.url));
const JQ_PROGRAM = path.join(here, 'lib', 'ingest-overlap-guard.jq');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  }
}

const SINCE = '2026-12-13T03:00:00Z';
const SELF = 100;

const job = (name: string, status: string, conclusion: string | null) => ({ name, status, conclusion });
const run = (over: Partial<GuardRun> & { id: number }): GuardRun => ({
  status: 'completed',
  conclusion: 'success',
  created_at: '2026-12-13T03:10:00Z',
  jobs: [job('Ingest Jobs (Shard 1 of 12)', 'completed', 'success')],
  ...over,
});

/** The jq program, run exactly as the workflow would run it. */
function decideWithJq(runs: GuardRun[]): { skip: boolean; reason: string } {
  const input = JSON.stringify({ runs, runId: SELF, sinceIso: SINCE });
  const res = spawnSync('jq', ['-c', '-f', JQ_PROGRAM], { input, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`jq failed: ${res.stderr || res.status}`);
  return JSON.parse(res.stdout);
}

const cases: Array<{ name: string; runs: GuardRun[]; skip: boolean; reasonIncludes?: string }> = [
  {
    name: 'an uncompleted run with an ingest job in progress skips the fire, whatever its age',
    runs: [run({ id: 1, status: 'in_progress', conclusion: null, created_at: '2026-12-13T01:00:00Z',
      jobs: [job('Ingest Jobs (Shard 4 of 12)', 'in_progress', null)] })],
    skip: true, reasonIncludes: 'run 1',
  },
  {
    name: 'a hung in-progress job older than the window still skips, and the reason names the cap',
    runs: [run({ id: 2, status: 'in_progress', conclusion: null, created_at: '2026-12-13T00:00:00Z',
      jobs: [job('Ingest Jobs (Shard 9 of 12)', 'in_progress', null)] })],
    skip: true, reasonIncludes: '120-minute',
  },
  {
    name: 'a merely queued run does not block the fire: it is not writing',
    runs: [run({ id: 3, status: 'queued', conclusion: null, created_at: '2026-12-13T02:00:00Z',
      jobs: [job('Ingest Jobs (Shard 7 of 12)', 'queued', null)] })],
    skip: false,
  },
  {
    name: 'a run that finished its ingest jobs inside the window skips the fire',
    runs: [run({ id: 4, created_at: '2026-12-13T03:05:00Z' })],
    skip: true, reasonIncludes: 'inside the window',
  },
  {
    name: 'a run that finished before the window does not skip it',
    runs: [run({ id: 5, created_at: '2026-12-13T01:00:00Z' })],
    skip: false,
  },
  {
    name: 'a green run whose ingest job was skipped did no work and does not count',
    runs: [run({ id: 6, created_at: '2026-12-13T03:05:00Z',
      jobs: [job('Skip if a recent run exists', 'completed', 'success'), job('Ingest Jobs (Shard 2 of 12)', 'completed', 'skipped')] })],
    skip: false,
  },
  { name: 'an empty run list does not skip', runs: [], skip: false, reasonIncludes: 'no run' },
  {
    name: 'this run is never its own blocker',
    runs: [run({ id: SELF, status: 'in_progress', conclusion: null,
      jobs: [job('Ingest Jobs (Shard 3 of 12)', 'in_progress', null)] })],
    skip: false,
  },
  {
    name: 'when both questions fire, the decision reports the one that is writing',
    runs: [
      run({ id: 7, created_at: '2026-12-13T03:05:00Z' }),
      run({ id: 8, status: 'in_progress', conclusion: null, created_at: '2026-12-13T02:00:00Z',
        jobs: [job('Ingest Jobs (Shard 5 of 12)', 'in_progress', null)] }),
    ],
    skip: true, reasonIncludes: 'run 8',
  },
  {
    name: 'a completed failure is neither writing nor finished work',
    runs: [run({ id: 9, conclusion: 'failure', created_at: '2026-12-13T03:05:00Z' })],
    skip: false,
  },
  {
    name: 'a run with no ingest job at all is not evidence of writing',
    runs: [run({ id: 10, status: 'in_progress', conclusion: null, created_at: '2026-12-13T03:05:00Z', jobs: [] })],
    skip: false,
  },
];

for (const c of cases) {
  const ts = decideOverlap(c.runs, { runId: SELF, sinceIso: SINCE });
  const jq = decideWithJq(c.runs);
  check(c.name, ts.skip === c.skip && jq.skip === c.skip, { expected: c.skip, ts, jq });
  if (c.reasonIncludes) {
    check(`${c.name} - both artefacts say why (${c.reasonIncludes})`,
      ts.reason.includes(c.reasonIncludes) && jq.reason.includes(c.reasonIncludes), { ts: ts.reason, jq: jq.reason });
  }
  check(`${c.name} - the workflow's jq program and the TypeScript function agree word for word`,
    ts.skip === jq.skip && ts.reason === jq.reason, { ts, jq });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
