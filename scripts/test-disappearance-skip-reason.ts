/**
 * Disappearance detection is skipped for a board, never for a run.
 *
 * The guard exists so a capped or failed fetch cannot expire a board's live jobs. It used to also fire whenever the
 * RUN had accumulated its job cap - a fact about the run, not the board. In the 01:16Z run on 22 Dec that marked 248
 * of 1,830 boards as incomplete, every one of them in the run's last third, so their dead postings were never expired
 * and stayed active: 2,810 rows we can prove are for postings their boards no longer list.
 *
 * Run: npx tsx scripts/test-disappearance-skip-reason.ts
 */
import assert from 'assert';
import { disappearanceSkipReason } from './ingest';

// A board that answered in full, late in a run that had spent its cap: the case that broke.
assert.strictEqual(disappearanceSkipReason(12, false, 0), null, 'a complete board is checked whatever the run has spent');

// The reasons that are genuinely about the board still skip.
assert.strictEqual(disappearanceSkipReason(0, false, 0), 'empty', 'a board that returned nothing is never expired from');
assert.strictEqual(disappearanceSkipReason(40, true, 0), 'incomplete', 'a listing cut short by a ceiling is not evidence of removal');
assert.strictEqual(disappearanceSkipReason(40, false, 2), 'incomplete', 'a board whose writes failed is not evidence either');
assert.strictEqual(disappearanceSkipReason(40, true, 3), 'incomplete', 'and the two together are still one skip');
assert.strictEqual(disappearanceSkipReason(1, false, 0), null, 'one job that answered in full is enough to check');

// Empty wins over incomplete: the log line and the safety reason differ, and "returned 0" is the more useful one.
assert.strictEqual(disappearanceSkipReason(0, true, 5), 'empty', 'a board that returned nothing reports empty, not incomplete');

console.log('disappearance skip reason test: 7 checks passed');
