/**
 * Exit 6 counts as a completed fire only when the log carries the record.
 *
 * The drain stops itself between boards when its budget runs out, prints its numbers, and exits 6. On 22 Dec that
 * made oracle red for stopping correctly, with 45 minutes of wall still unused. The workflow now treats exit 6 as
 * success - but only when both halves of the record are in the log, because a 6 that printed nothing is a run that
 * left no evidence of what it did, and turning that green is how a silent stop hides.
 *
 * The gate is a script so it can be tested with fixtures rather than trusted. These cells are the fixtures.
 *
 * Run: npx tsx scripts/test-backfill-exit-gate.ts
 */
import assert from 'assert';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const GATE = path.resolve(process.cwd(), 'scripts/backfill-exit-gate.sh');
assert.ok(fs.existsSync(GATE), `expected the gate at ${GATE}`);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exit-gate-'));

function log(name: string, body: string): string {
  const p = path.join(dir, name);
  fs.writeFileSync(p, body);
  return p;
}

/** The gate's verdict, as the workflow reads it: exit 0 means "this 6 is a completed fire". */
function gate(file: string): { code: number; out: string } {
  try {
    const out = execFileSync('bash', [GATE, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (err) {
    const e = err as { status?: number; stderr?: string };
    return { code: e.status ?? 1, out: String(e.stderr || '') };
  }
}

// Cell 1 - the fire this exists for: a per-source line, a Done JSON, nothing after it.
const good = log(
  'good.log',
  [
    '=== oracle: 11 boards (detail mode: 1 request per posting)',
    '--- oracle: 30 of 297 boards visited, 30171 postings fetched, 7257 rows with no body found, 2234 had a body to write, 2234 written',
    'Done. {"oracle":{"boards":30,"written":2234}}',
    '',
  ].join('\n')
);
assert.strictEqual(gate(good).code, 0, 'a per-source line plus a parsing JSON summary is a completed fire');

// Cell 2 - a 6 with nothing: the run died before it printed anything. Not a completed fire, and it must not pass.
assert.notStrictEqual(gate(log('silent.log', 'HANDLERS_READY\n') ).code, 0, 'a silent exit is not a completed fire');

// Cell 3 - the JSON but no per-source line: it stopped before the first source, so there is no record of work.
assert.notStrictEqual(
  gate(log('empty-summary.log', 'Done. {}\n')).code,
  0,
  'an empty summary with no per-source line is not a record of work'
);

// Cell 4 - a truncated or corrupt summary must not pass just because the line starts with "Done.".
assert.notStrictEqual(
  gate(log('corrupt.log', '--- oracle: 1 of 297 boards visited, 0 postings fetched\nDone. {"oracle":\n')).code,
  0,
  'a summary that does not parse fails the gate'
);

// Cell 5 - the summary has to be the LAST line, because that is the line the workflow copies. Numbers printed after
// it would mean the workflow copies something that is not the summary.
assert.notStrictEqual(
  gate(log('trailing.log', '--- oracle: 1 of 297 boards visited, 0 postings fetched\nDone. {"oracle":{}}\nstill working...\n')).code,
  0,
  'a summary that is not the last line fails the gate'
);

// Cell 6 - trailing blank lines are normal (console.log adds one) and must not fail it.
assert.strictEqual(
  gate(log('blanks.log', '--- oracle: 1 of 297 boards visited, 0 postings fetched\nDone. {"oracle":{}}\n\n\n')).code,
  0,
  'trailing blank lines are not a failure'
);

// Cell 7 - a missing log is an error, not a pass.
assert.notStrictEqual(gate(path.join(dir, 'nope.log')).code, 0, 'a missing log fails the gate');

// Cell 8 - the production log that failed on 26 Dec 2026 (run 51985149373, careerplug): the real per-source line and the
// real summary, with the out-of-time reason on stderr where the workflow's `tee` never sees it. This is the cell that
// would have caught the divergence, so it is built from the job log rather than from the parser's expectation.
assert.strictEqual(
  gate(
    log(
      'careerplug-real.log',
      [
        '--- careerplug: 78 of 297 boards visited, 4042 postings fetched, 47 rows with no body found, 2 had a body to write, 2 written, 45 still with no body anywhere, 35 came back with no body at the source, 394 rows had no posting date, 2 dates fetched, 2 filled, 0 differ and were left alone',
        '',
        'Done. {"careerplug":{"boards":78,"boards_total":297,"fetch_failed":0,"fetched":4042,"candidates":47,"attempted":2,"written":2,"still_missing":45,"posted_at_fillable":394,"posted_at_fetched":2,"posted_at_differs":0,"posted_at_written":2,"empty_at_source":35,"refused_no_body":0,"boards_refused":0}}',
        '',
      ].join('\n')
    )
  ).code,
  0,
  'the real careerplug record from 26 Dec is a completed fire, not a silent stop'
);

// Cell 9 - the shape before #3470 still passes, so a producer that has not moved yet is not failed by the gate.
assert.strictEqual(
  gate(log('legacy.log', '--- oracle: 1 boards visited, 0 postings fetched\nDone. {"oracle":{}}\n')).code,
  0,
  'the pre-#3470 per-source shape is still accepted'
);

fs.rmSync(dir, { recursive: true, force: true });
console.log('backfill exit gate test: 9 checks passed');
