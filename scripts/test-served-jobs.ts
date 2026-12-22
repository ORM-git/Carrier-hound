/**
 * The served-jobs log: what may be written, and what must never break a feed.
 *
 * Run: npx tsx scripts/test-served-jobs.ts
 */
import assert from 'assert';
import { sanitiseServedIds, SERVED_BATCH_MAX } from '../src/lib/jobs/servedJobs';

const A = '000044d6-aef5-46b6-b808-220e3bb9224a';
const B = '144ada96-76ad-47b6-83d7-2870776bf652';

// 1 - ids only, in the shape the column accepts.
assert.deepStrictEqual(sanitiseServedIds([A, B]), [A, B]);

// 2 - duplicates collapse: the same job served twice on one page is one fact.
assert.deepStrictEqual(sanitiseServedIds([A, A, B]), [A, B]);

// 3 - anything that is not a uuid is dropped, not passed through to a column that would reject the whole batch.
assert.deepStrictEqual(sanitiseServedIds([A, 'not-a-uuid', null, 42, { id: A }, '']), [A]);

// 4 - case is normalised, because a uuid is the same row either way.
assert.deepStrictEqual(sanitiseServedIds([A.toUpperCase()]), [A]);

// 5 - a page cannot write an unbounded array.
assert.strictEqual(sanitiseServedIds(Array.from({ length: 500 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)).length, SERVED_BATCH_MAX);

// 6 - nothing usable means no write at all.
assert.deepStrictEqual(sanitiseServedIds(undefined), []);
assert.deepStrictEqual(sanitiseServedIds([]), []);

console.log('served jobs: 6 cells passed');
