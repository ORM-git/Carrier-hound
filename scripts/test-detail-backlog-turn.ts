/**
 * A backlog turn for adapters that can only date a row by fetching its detail page (28 Dec 2026).
 *
 * careerplug's list carries no date at all, so every dated row comes from a per-posting detail fetch, bounded at
 * `maxDetailFetchesPerBoard = 12` per board per run. New rows are class 0 and always outrank a stored row, so a board
 * that produces a few new rows every run never spends a slot on the rows already stored: measured that day, 72% of
 * the board's rows were dated and 40 rows first seen in a day had none.
 *
 * Every nth run now puts the undated stored rows in front of everything. What these cells hold:
 *   1. The turn is deterministic from the run's own start time, so two runs of the same clock behave the same and a
 *      test never depends on when it runs.
 *   2. On a turn, an undated stored row sorts before a new row; off a turn it does not.
 *   3. The careerplug call site actually passes the flag, so a regression to the old ordering fails here.
 *
 * Run: npx tsx scripts/test-detail-backlog-turn.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DETAIL_BACKLOG_EVERY_NTH_RUN,
  detailBacklogTurn,
  detailPriority,
  orderDetailCandidates,
} from './adapters/descriptionFetch';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const HOUR = 3600000;
// A fire starting at 10:00Z on a 2-hour slot boundary.
const SLOT_START = Date.parse('2026-12-28T10:00:00Z');

// 1. Deterministic cadence.
// The phase depends on the epoch, so the cells assert the invariant and not a phase: exactly one turn in every three
// consecutive slots, and the pattern repeats every three slots (six hours at the 2-hour slot size).
const threeSlots = [0, 2, 4].map((h) => detailBacklogTurn(SLOT_START + h * HOUR, 3));
check('exactly one of three consecutive slots is a backlog turn', threeSlots.filter(Boolean).length === 1, threeSlots);
check('the pattern repeats every three slots', detailBacklogTurn(SLOT_START + 6 * HOUR, 3) === detailBacklogTurn(SLOT_START, 3));
check('two runs in the same slot agree', detailBacklogTurn(SLOT_START + 60_000, 3) === detailBacklogTurn(SLOT_START, 3));
check('the same instant always gives the same answer', detailBacklogTurn(SLOT_START) === detailBacklogTurn(SLOT_START));
check('the default cadence is three', DETAIL_BACKLOG_EVERY_NTH_RUN === 3);
check('a nonsense cadence never claims a turn', detailBacklogTurn(SLOT_START, 0) === false && detailBacklogTurn(NaN, 3) === false);

// 2. Ordering. Three candidates: a brand new row, an undated stored row with a good body, and a stored row with a body.
type Candidate = { id: string; known: { description?: string | null; posted_at?: string | null; refresh?: boolean } | null };
const fresh: Candidate = { id: 'new', known: null };
const undated: Candidate = { id: 'undated', known: { description: 'x'.repeat(900), posted_at: null } };
const dated: Candidate = { id: 'dated', known: { description: 'x'.repeat(900), posted_at: '2026-12-20T00:00:00Z' } };
const candidates = [dated, undated, fresh];
const isBacklog = (c: Candidate) => !!c.known && !c.known.posted_at;
const priorityOf = (c: Candidate) => detailPriority(c.known);

const offTurn = orderDetailCandidates(candidates, priorityOf, { backlogFirst: false, isBacklog }).map((c) => c.id);
const onTurn = orderDetailCandidates(candidates, priorityOf, { backlogFirst: true, isBacklog }).map((c) => c.id);
check('off a turn the new row goes first, as before', offTurn[0] === 'new', offTurn);
check('on a turn the undated stored row goes first', onTurn[0] === 'undated', onTurn);
check('and the new row still precedes the optional refresh', onTurn.indexOf('new') < onTurn.indexOf('dated'), onTurn);
check('nothing is dropped or duplicated by the reorder', onTurn.length === 3 && new Set(onTurn).size === 3, onTurn);
check('without the options the old order is unchanged', JSON.stringify(orderDetailCandidates(candidates, priorityOf).map((c) => c.id)) === JSON.stringify(offTurn));

// 3. The call site.
const src = fs.readFileSync(path.join(process.cwd(), 'scripts', 'adapters', 'careerplug.ts'), 'utf8');
check('careerplug computes the turn from its own start time', /const backlogFirst = detailBacklogTurn\(startedAt\);/.test(src));
check('careerplug passes it to the ordering', /backlogFirst, isBacklog:/.test(src));
check('and its backlog predicate is "stored, and no date"', /return !!known && !known\.posted_at;/.test(src));
check('the cap is unchanged, because the fix is ordering and not budget', /maxDetailFetchesPerBoard = 12/.test(src));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
