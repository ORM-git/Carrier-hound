/**
 * The order a board spends its detail budget, and the rule that changed on 23 Dec 2026.
 *
 * The review found 124,309 of 777,623 feed-eligible active rows with no usable description (16.0%). A run does fill
 * them when it reaches them - one full run on 23 December wrote 7,655 descriptions across seven sources - but nothing
 * put them in a queue: an adapter that found a stored row counted it as backlog and skipped it, so a row with no body
 * was never fetched again by any run. The dedicated backfill was the only path, and it does not keep up.
 *
 * The policy now: a stored row with a usable body is reused; a stored row whose body is a stub is work for this pass;
 * and the budget goes to new jobs first, then those rows, then the optional refreshes. The order matters because the
 * budget is finite: a deferred new job is a row the feed has never seen, a deferred missing-body row is a job a reader
 * cannot judge, and a deferred refresh costs nothing because the stored body is still there.
 *
 * Run: npx tsx scripts/test-detail-fetch-order.ts
 */
import assert from 'node:assert/strict';
import { DESCRIPTION_STUB_FLOOR, detailPriority, isStubDescription, orderDetailCandidates, reusableStoredBody } from './adapters/descriptionFetch';

let passed = 0;
const check = (name: string, fn: () => void) => {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

check('a row we hold with a real body is optional work; a stub or no row is work', () => {
  assert.equal(detailPriority(undefined), 0, 'no stored row: new work');
  assert.equal(detailPriority({ description: null }), 1, 'stored, no body: work this pass');
  assert.equal(detailPriority({ description: '' }), 1, 'stored, empty body: work this pass');
  assert.equal(detailPriority({ description: 'short' }), 1, `stored, under the ${DESCRIPTION_STUB_FLOOR}-char floor: work this pass`);
  assert.equal(detailPriority({ description: 'x'.repeat(DESCRIPTION_STUB_FLOOR + 1) }), 2, 'stored, usable body: a refresh');
  assert.equal(detailPriority({ description: 'x'.repeat(DESCRIPTION_STUB_FLOOR + 1) }, 'x'.repeat(DESCRIPTION_STUB_FLOOR + 1)), 1, 'a body identical to the list stub is still a stub');
});

check('a refresh mark keeps the row in the map, sorts it last, and is never reusable', () => {
  const usable = { description: 'x'.repeat(DESCRIPTION_STUB_FLOOR + 1) };
  // The mark does not change which class the row sorts in - a refresh row still goes behind the rows with no body -
  // but it decides whether the row is served from storage or fetched (23 Dec, design review).
  assert.equal(detailPriority({ ...usable, refresh: true }), 2, 'a marked refresh row is optional work');
  assert.equal(reusableStoredBody({ ...usable, refresh: true }), false, 'a marked refresh row must be fetched');
  assert.equal(reusableStoredBody(usable), true, 'an unmarked row with a usable body is reused');
  assert.equal(reusableStoredBody({ description: 'short' }), false, 'a stored stub is replaceable, not reusable');
  assert.equal(reusableStoredBody(null), false, 'no stored row: nothing to reuse');
  assert.equal(reusableStoredBody({ ...usable, refresh: true }, 'x'.repeat(DESCRIPTION_STUB_FLOOR + 1)), false, 'the mark wins over the body');
});

check('the budget order is new, then missing body, then refresh, and stable inside a class', () => {
  const items = [
    { id: 'refresh-1', stored: { description: 'x'.repeat(600) } },
    { id: 'stub-1', stored: { description: 'short' } },
    { id: 'new-1', stored: undefined },
    { id: 'refresh-2', stored: { description: 'y'.repeat(600) } },
    { id: 'stub-2', stored: { description: '' } },
    { id: 'new-2', stored: undefined },
  ];
  const ordered = orderDetailCandidates(items, (i) => detailPriority(i.stored));
  assert.deepEqual(
    ordered.map((i) => i.id),
    ['new-1', 'new-2', 'stub-1', 'stub-2', 'refresh-1', 'refresh-2'],
    'new first, then stored rows with no usable body, then refreshes, each class in the board\'s own order'
  );
});

check('the budget order puts a marked refresh row behind every stub, not in front of it', () => {
  const items = [
    { id: 'refresh-marked', stored: { description: 'x'.repeat(600), refresh: true } },
    { id: 'stub-1', stored: { description: 'short' } },
    { id: 'new-1', stored: undefined },
    { id: 'refresh-unmarked', stored: { description: 'y'.repeat(600) } },
  ];
  const ordered = orderDetailCandidates(items, (i) => detailPriority(i.stored));
  assert.deepEqual(
    ordered.map((i) => i.id),
    ['new-1', 'stub-1', 'refresh-marked', 'refresh-unmarked'],
    'new first, then a stored row with no usable body, then refreshes in the board order - marked or not'
  );
});

check('a stub body is not a description', () => {
  assert.equal(isStubDescription(''), true);
  assert.equal(isStubDescription(null), true);
  assert.equal(isStubDescription('   '), true);
  assert.equal(isStubDescription('a'.repeat(DESCRIPTION_STUB_FLOOR - 1)), true);
  assert.equal(isStubDescription('a'.repeat(DESCRIPTION_STUB_FLOOR)), false);
});

// The floor belongs to the source (row 508). One flat floor made a real body of 380 characters look like a list snippet.
const LIST_STUB = 's'.repeat(129);
const body = (length: number) => 'b'.repeat(length);
/** The two answers a caller joins: the stored text is not reused, and the fetched one is a description. */
const replacesStored = (stored: string, fetched: string, floor?: number) =>
  !reusableStoredBody({ description: stored }, null, floor) && !isStubDescription(fetched, null, floor);

check('a short real body replaces a stored stub when the source floor is below its length', () => {
  assert.equal(replacesStored(LIST_STUB, body(380), 300), true, '380 characters is a body for a source with a floor of 300');
});

check('a body under the source floor does not replace a stored stub', () => {
  assert.equal(replacesStored(LIST_STUB, body(380), 500), false, '380 characters is a stub for a source with a floor of 500');
  // 450 is over the default, so it is red for a rule that applies the default to every source.
  assert.equal(replacesStored(LIST_STUB, body(450), 500), false, '450 characters is a stub for a source with a floor of 500');
});

check('a body equal to the list stub is a stub, whatever its length and the floor', () => {
  assert.equal(isStubDescription(body(380), body(380), 100), true, 'longer than the floor, and still the list stub');
  assert.equal(isStubDescription(body(900), ` ${body(900)} `), true, 'longer than the default, and still the list stub');
});

check('an empty body is a stub even when the floor is 0', () => {
  for (const empty of ['', '   ', null, undefined]) assert.equal(isStubDescription(empty, null, 0), true, 'nothing is not a description');
});

check('a stored body is reused by the floor its caller passes', () => {
  assert.equal(reusableStoredBody({ description: body(380) }, null, 300), true, 'over the source floor: reused');
  assert.equal(reusableStoredBody({ description: body(450) }, null, 500), false, 'under the source floor: fetched again');
});

check('a stored body takes its priority from the floor its caller passes', () => {
  assert.equal(detailPriority({ description: body(380) }, null, 300), 2, 'over the source floor: optional work');
  assert.equal(detailPriority({ description: body(450) }, null, 500), 1, 'under the source floor: missing body');
});

check('a caller that passes no floor keeps the default of 400', () => {
  assert.equal(replacesStored(LIST_STUB, body(399)), false, '399 characters is a stub');
  assert.equal(replacesStored(LIST_STUB, body(400)), true, '400 characters is a body');
  assert.equal(reusableStoredBody({ description: body(399) }), false);
  assert.equal(reusableStoredBody({ description: body(400) }), true);
  assert.equal(detailPriority({ description: body(399) }), 1);
  assert.equal(detailPriority({ description: body(400) }), 2);
});

console.log(`${passed} detail fetch-order checks passed. Pure rules only, no network.`);
