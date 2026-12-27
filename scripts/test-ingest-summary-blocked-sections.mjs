#!/usr/bin/env node
/**
 * The step summary must name every blocked board a run lost, whichever of the report's three blocked
 * tables it landed in, and must count only the per-board table's own rows.
 *
 * This is the cell the missing third section needed: the report grew a "Blocked, inferred and persisting"
 * table and the summary read two headings, so a run whose blocked boards were all inferred-and-persisting
 * printed "blocked: 2" and named neither.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ingest-summary-'));
const report = path.join(dir, 'ingest-report.md');
fs.writeFileSync(report, [
  '# Ingest report - shard 3',
  '',
  '- sources: 3 of 3 attempted, 1 returned rows, 0 left',
  '- blocked: 3 board(s) turned away by a bot challenge - kept in rotation, not counted as failures',
  '',
  '| source | type | fetched | written | unchanged | skipped | warnings | errors | blocked |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| Alpha | rippling | 10 | 9 | 1 | 0 | 0 | 0 | 0 |',
  '| Beta | rippling | 0 | 0 | 0 | 0 | 0 | 0 | 1 |',
  '',
  '## Blocked (bot challenge - kept in rotation, not a failure)',
  '',
  '| source | type | kind | message |',
  '| --- | --- | --- | --- |',
  '| Beta | rippling | declared | ats.rippling.com answered a challenge |',
  '',
  '## Blocked long (more than a day, seen at the previous visit too)',
  '',
  '| source | type | kind | first seen |',
  '| --- | --- | --- | --- |',
  '| LongBoard | rippling | declared | 2026-12-20T00:00:00Z |',
  '',
  '## Blocked, inferred and persisting (the guess may be wrong - worth a look)',
  '',
  '| source | type | kind | first seen |',
  '| --- | --- | --- | --- |',
  '| GuessBoard | wpjobs | inferred | 2026-12-19T00:00:00Z |',
  '',
].join('\n'));

const out = execFileSync(process.execPath, ['scripts/ingest-summary.mjs', report], { encoding: 'utf8' });

assert.ok(out.includes('Beta'), 'a declared block is named');
assert.ok(out.includes('LongBoard'), 'a long-blocked board is named');
assert.ok(out.includes('GuessBoard'), 'a board in the inferred-and-persisting table is named - this is the section the summary used to drop');

// The rows of those three tables also start with "|"; they are not boards and must not be counted as such.
assert.ok(out.includes('(of 2)'), `the board count is the per-board table's own rows, got: ${out.match(/Top \d+ boards by jobs fetched \(of \d+\)/)?.[0]}`);
assert.ok(!out.includes('(of 6)'), 'the three blocked tables were not counted as boards');

console.log('ingest-summary blocked sections: 5/5 cells');
