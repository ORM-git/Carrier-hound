/**
 * A deferred source keeps its wait count (1 Jan 2027).
 *
 * The queue is the only durable record of who has been waiting, and it used to be truncated at DEFERRED_QUEUE_LIMIT
 * with the dropped ids re-entering at zero. Because the queue is written oldest-wait-first, the dropped ids were always
 * the newest deferred - so on a shard that defers more than the cap on every visit, the same sources restarted at zero
 * forever and could never reach DEFERRALS_BEFORE_UNCONDITIONAL. Two checks below pin that down: no count is lost when
 * the deferred set is larger than the cap, and a source deferred past the cap is still promoted on its third visit.
 */
import assert from 'node:assert/strict';
import {
  DEFERRALS_BEFORE_UNCONDITIONAL,
  DEFERRED_QUEUE_LIMIT,
  promoteNeverVisited,
} from './ingest';

let failures = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL - ${name}`);
    console.error(`  ${(error as Error).message}`);
  }
}

/** A slice larger than the old cap, none of it ever visited, and a budget that promotes one source per visit. */
function bigSlice(size: number) {
  return Array.from({ length: size }, (_, i) => ({ id: `board-${i}`, type: 'htmllist' }));
}
const SLICE = bigSlice(DEFERRED_QUEUE_LIMIT + 50);
const ONE_BOARD_BUDGET = 2; // one 1.5 s list board, so exactly one is promoted per visit

check('the queue keeps a count for every deferred source, not just the first cap-load', () => {
  const result = promoteNeverVisited(SLICE, new Map(), ONE_BOARD_BUDGET, new Map());
  assert.equal(result.promoted.length, 1, 'one source is promoted under this budget');
  assert.equal(result.deferred.length, SLICE.length - 1, 'everything else is deferred');
  assert.equal(
    result.queue.length,
    result.deferred.length,
    'the queue must carry one entry per deferred source; a shorter queue is the truncation this change removes'
  );
  const last = result.queue[result.queue.length - 1];
  assert.ok(last, 'the last deferred source must still be in the queue');
  assert.equal(last.deferred, 1, 'and it must carry its first deferral, not zero');
});

check('a source deferred past the cap is promoted on its third visit', () => {
  // The tail of the queue is the id that the old cap would have dropped on every visit.
  const tailId = SLICE[SLICE.length - 1].id;
  const never = new Map<string, string>();

  const first = promoteNeverVisited(SLICE, never, ONE_BOARD_BUDGET, new Map());
  assert.ok(first.queue.some((entry) => entry.id === tailId), 'the tail source is recorded after visit 1');

  const carry1 = new Map(first.queue.map((entry) => [entry.id, entry.deferred]));
  const second = promoteNeverVisited(SLICE, never, ONE_BOARD_BUDGET, carry1);
  assert.ok(second.queue.some((entry) => entry.id === tailId), 'the tail source is still recorded after visit 2');

  const carry2 = new Map(second.queue.map((entry) => [entry.id, entry.deferred]));
  assert.equal(carry2.get(tailId), DEFERRALS_BEFORE_UNCONDITIONAL, 'it reaches the second deferral');
  const third = promoteNeverVisited(SLICE, never, ONE_BOARD_BUDGET, carry2);
  assert.ok(
    third.promoted.some((source) => source.id === tailId),
    'on the third visit it is promoted regardless of the budget - the bound that makes a backlog drain'
  );
});

check('a source that fits is unaffected: the count still climbs one visit at a time', () => {
  const small = bigSlice(3);
  const never = new Map<string, string>();
  const first = promoteNeverVisited(small, never, ONE_BOARD_BUDGET, new Map());
  assert.equal(first.queue.length, 2);
  for (const entry of first.queue) assert.equal(entry.deferred, 1);
  const second = promoteNeverVisited(small, never, ONE_BOARD_BUDGET, new Map(first.queue.map((e) => [e.id, e.deferred])));
  const waited = new Map(second.queue.map((entry) => [entry.id, entry.deferred]));
  assert.equal(waited.get('board-2'), 2, 'a source deferred twice is at its second deferral');
  assert.equal(
    waited.get('board-0'),
    1,
    'a source that was promoted last visit and is deferred again starts its new wait at one, which is correct'
  );
});

check('the guard does not fire on a slice that cannot overflow it', () => {
  // One entry per deferred source cannot outgrow the slice. A duplicate id in the slice is the shape that would, and
  // the guard must throw rather than truncate or write it.
  const duplicated = [{ id: 'board-0', type: 'htmllist' }, { id: 'board-0', type: 'htmllist' }];
  const result = promoteNeverVisited(duplicated, new Map(), ONE_BOARD_BUDGET, new Map());
  assert.equal(result.queue.length, 1, 'two slice entries with one id are one deferred source, so this stays honest');
});

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
