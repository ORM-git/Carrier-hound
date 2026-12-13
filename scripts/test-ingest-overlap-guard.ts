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
import fs from 'node:fs';
import os from 'node:os';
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


// ---- The exact shell text the workflow runs ---------------------------------------------------------
// Everything above tests the program. This drives the step's own run: block, extracted from ingest.yml at test
// time, with a stand-in gh on PATH that answers from a fixture - closing the last untested link in the chain.

function guardStepScript(): string {
  const yml = fs.readFileSync(path.join(here, '..', '.github', 'workflows', 'ingest.yml'), 'utf8').split('\n');
  const from = yml.findIndex((l, i) => l.trim() === 'run: |'
    && yml.slice(Math.max(0, i - 14), i).some((x) => x.includes('Check for a recent real run')));
  if (from === -1) throw new Error('guard step run block not found in ingest.yml');
  const indent = (yml[from + 1].match(/^ */) || [''])[0].length;
  const body: string[] = [];
  for (let i = from + 1; i < yml.length; i++) {
    const line = yml[i];
    if (line.trim() === '') { body.push(''); continue; }
    const lead = (line.match(/^ */) || [''])[0].length;
    if (lead < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n');
}

function runShellGuard(runs: any[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-guard-'));
  const fixture = path.join(dir, 'runs.json');
  fs.writeFileSync(fixture, JSON.stringify({ workflow_runs: runs }));
  const gh = path.join(dir, 'gh');
  const ghBody = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'url="$2"; filter=""',
    'shift 2 || true',
    'while [ $# -gt 0 ]; do case "$1" in --jq) filter="$2"; shift 2;; *) shift;; esac; done',
    'case "$url" in',
    `  *"/runs?per_page="*) jq -r "$filter" "${fixture}" ;;`,
    `  *"/jobs?"*) id=$(echo "$url" | sed -E 's#.*/runs/([0-9]+)/jobs.*#\\1#'); jq -c --argjson id "$id" '{jobs: ((.workflow_runs[] | select(.id == $id) | .jobs) // [])}' "${fixture}" | jq -r "$filter" ;;`,
    '  *) echo "stand-in gh: unexpected url $url" >&2; exit 1 ;;',
    'esac',
  ].join('\n');
  fs.writeFileSync(gh, ghBody);
  fs.chmodSync(gh, 0o755);
  const out = path.join(dir, 'gh_output');
  fs.writeFileSync(out, '');
  const script = path.join(dir, 'step.sh');
  fs.writeFileSync(script, guardStepScript());
  const res = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      REPO: 'fixture/repo',
      RUN_ID: String(SELF),
      RECENT_MINUTES: '50',
      EVENT: 'schedule',
      DB_SKIP: 'false',
      GITHUB_OUTPUT: out,
    },
  });
  if (res.status !== 0) throw new Error(`guard step failed: ${res.stderr || res.stdout}`);
  return fs.readFileSync(out, 'utf8');
}

const writingNow = [run({ id: 1, status: 'in_progress', conclusion: null, created_at: '2026-12-13T01:00:00Z',
  jobs: [job('Ingest Jobs (Shard 4 of 12)', 'in_progress', null)] }) as any];
const quiet = [run({ id: 2, status: 'queued', conclusion: null, created_at: '2026-12-13T02:00:00Z',
  jobs: [job('Ingest Jobs (Shard 7 of 12)', 'queued', null)] }) as any];

const shellWriting = runShellGuard(writingNow);
check("the step's own shell text skips when a run is writing right now", shellWriting.includes('skip=true'), shellWriting);
const shellQuiet = runShellGuard(quiet);
check("the step's own shell text does not skip when nothing is writing", shellQuiet.includes('skip=false'), shellQuiet);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
