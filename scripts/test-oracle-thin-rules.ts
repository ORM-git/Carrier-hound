/**
 * The rules the oracle thin pass runs on, asserted without a database, a network or a child process.
 *
 * This pass is the one place in the corpus that replaces text that already exists, so its guard is the thing that
 * most needs cells: a body at or above the floor over stored text of 1-59 characters, and nothing else. The cells
 * below pin both sides of every boundary - 59/60 characters of stored text, 399/400 characters of body, and the
 * empty row that belongs to the drain rather than here.
 *
 * Run: npx tsx scripts/test-oracle-thin-rules.ts
 */
import assert from 'assert';
import { DESCRIPTION_STUB_FLOOR } from './adapters/descriptionFetch';
import { THIN_MAX, boardOfJobId, boardPrefixFor, classifyReach, isThinRow, sameBoard, shouldReplace } from './backfill-oracle-thin-rules';

const body = (n: number) => 'x'.repeat(n);

// --- which rows are in the pass ----------------------------------------------------------------------------------
assert.strictEqual(THIN_MAX, 59, 'the class is the census own < 60');
assert.strictEqual(isThinRow(body(1)), true, '1 character is thin');
assert.strictEqual(isThinRow(body(59)), true, '59 characters is thin');
assert.strictEqual(isThinRow(body(60)), false, '60 characters is not - the census does not count it');
assert.strictEqual(isThinRow(body(400)), false, 'a real body is not thin');
assert.strictEqual(isThinRow(''), false, 'no text at all is the drain row, not this pass');
assert.strictEqual(isThinRow('   '), false, 'whitespace is no text either');
assert.strictEqual(isThinRow(null), false, 'and neither is null');

// --- the only write this pass may make ---------------------------------------------------------------------------
assert.strictEqual(shouldReplace(body(22), body(400)), true, 'a real body over 22 characters of junk is written');
assert.strictEqual(shouldReplace(body(22), body(3999)), true, 'and over the same junk with a long body');
assert.strictEqual(shouldReplace(body(22), body(399)), false, 'a body one character under the floor is not a body');
assert.strictEqual(shouldReplace(body(59), body(400)), true, '59 characters of stored text is still this pass row');
assert.strictEqual(shouldReplace(body(60), body(4000)), false, '60 characters of stored text is never replaced, however good the body');
assert.strictEqual(shouldReplace('', body(4000)), false, 'a row with no text belongs to the drain, not here');
assert.strictEqual(shouldReplace(body(22), ''), false, 'an empty fetch writes nothing');
assert.strictEqual(shouldReplace(body(22), null), false, 'and neither does a missing one');
assert.strictEqual(shouldReplace(body(22), '   '), false, 'nor whitespace');

// --- which class rows the fetch actually reached ------------------------------------------------------------------
const reach = classifyReach(
  ['ecwr-cx_1-111', 'ecwr-cx_1-222', 'ecwr-cx_1-333'],
  ['ecwr-cx_1-111', '222', 'something-else-444']
);
assert.deepStrictEqual(reach.attempted, ['ecwr-cx_1-111', 'ecwr-cx_1-222'], 'a row returned under its full id or its suffix was attempted');
assert.deepStrictEqual(reach.beyondCap, ['ecwr-cx_1-333'], 'a row the fetch never returned was not attempted');
assert.deepStrictEqual(classifyReach([], []), { attempted: [], beyondCap: [] }, 'an empty board is not an error');
assert.deepStrictEqual(classifyReach(['a-1'], ['a-1']).beyondCap, [], 'nothing is beyond the cap when everything came back');


// --- board prefixes, for both id formats smartrecruiters uses ------------------------------------------------------
assert.strictEqual(boardPrefixFor('oracle', 'eofd.fa.us6.oraclecloud.com:CX_1001'), 'eofd-cx_1001', 'oracle: host label + site');
assert.strictEqual(boardPrefixFor('smartrecruiters', 'AccorHotel'), 'AccorHotel', 'a plain board name is the prefix, case preserved for the index');
assert.strictEqual(sameBoard('AccorHotel', 'accorhotel'), true, 'board ids compare case-insensitively');
assert.strictEqual(sameBoard('BoschGroup', 'boschgroup'), true, 'including the colon-format boards');
assert.strictEqual(boardOfJobId('accorhotel-744000164016360'), 'accorhotel', 'a dash id derives its board');
assert.strictEqual(boardOfJobId('BoschGroup:744000167098589'), 'boschgroup', 'a colon id derives its board, lowercased');
assert.strictEqual(boardOfJobId('noseparator'), null, 'an id with neither separator is refused, not guessed');
assert.strictEqual(boardOfJobId(''), null, 'and so is an empty one');
console.log('\noracle thin rules test: 29 passed');
