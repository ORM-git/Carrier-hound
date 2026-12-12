/**
 * Unit tests for buildFeedTotals: the only logic in the feed-total write path that can be wrong.
 * Run: npx tsx scripts/test-feed-totals.ts
 */
import assert from 'node:assert/strict';
import { buildFeedTotals } from './lib/feedTotals';

const at = new Date('2026-12-12T02:00:00.000Z');

assert.deepEqual(buildFeedTotals(665971, at), { counts: { all: 665971 }, computed_at: '2026-12-12T02:00:00.000Z' }, 'a real count is kept');

// 0 is a real answer and must survive: an empty corpus is not an error.
assert.deepEqual(buildFeedTotals(0, at).counts, { all: 0 }, 'zero is kept as zero');

// A failed count must not look like an empty corpus.
assert.deepEqual(buildFeedTotals(null, at).counts, { all: null }, 'null stays null');
assert.deepEqual(buildFeedTotals(undefined, at).counts, { all: null }, 'undefined becomes null');
assert.deepEqual(buildFeedTotals(Number.NaN, at).counts, { all: null }, 'NaN becomes null');

console.log('test-feed-totals: 5 assertions passed');
