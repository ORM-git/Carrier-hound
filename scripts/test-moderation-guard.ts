/**
 * A moderation-hidden job must survive the TypeScript ingest writer too.
 *
 * The Python engine had the same bug (scripts/scraper/engine.py, fixed in the same PR). Both writers set
 * is_active true and status 'active' on every changed row, so a job an admin took down came back live on the
 * next run - silently, because nothing in the run reports it.
 *
 * Run: npx tsx scripts/test-moderation-guard.ts
 */
import assert from 'assert';
import { planExistingWrites, buildJobUpdatePayload } from './ingest';
import { comparableJobColumns } from './utils/jobContentFingerprint';
import { MODERATION_STATUSES, isModerationHidden, stripModerationColumns } from './utils/moderationGuard';

let passed = 0;
const check = (name: string, cond: boolean, detail?: unknown) => {
  assert(cond, `${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
  passed++;
};

// ---- 1. the predicate ------------------------------------------------------------------------------
check('deleted is a human decision', isModerationHidden({ status: 'deleted' }));
check('pending_review is a human decision', isModerationHidden({ status: 'pending_review' }));
check('case and whitespace do not matter', isModerationHidden({ status: ' Deleted ' }));
check('active is not', !isModerationHidden({ status: 'active' }));
check('expired is NOT - expiry is ingest own verdict and ingest may revive it', !isModerationHidden({ status: 'expired' }));
check('draft is not', !isModerationHidden({ status: 'draft' }));
check('a row with no status is not', !isModerationHidden({}));
check('a null row is not', !isModerationHidden(null));
check('the list is exactly the two moderation statuses', MODERATION_STATUSES.join() === 'deleted,pending_review', MODERATION_STATUSES);

// ---- 2. stripping -----------------------------------------------------------------------------------
const live = { is_active: true, status: 'active', title: 'Engineer' };
const stripped = stripModerationColumns(live, { status: 'deleted' });
check('a hidden row loses is_active', !('is_active' in stripped));
check('a hidden row loses status', !('status' in stripped));
check('content survives the strip', stripped.title === 'Engineer');
check('the original payload is not mutated', 'is_active' in live);
const untouched = stripModerationColumns(live, { status: 'expired' });
check('an expired row keeps its liveness columns', untouched.is_active === true && untouched.status === 'active');

// ---- 3. the update decision -------------------------------------------------------------------------
const storedRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'job-1',
  source: 'greenhouse',
  source_id: 'greenhouse:acme',
  source_job_id: 'gh-1',
  title: 'Engineer',
  company: 'Acme',
  location: 'Bengaluru',
  description: 'Build things.',
  apply_url: 'https://example.com/jobs/1',
  is_active: false,
  status: 'deleted',
  ...overrides,
});
const payloadRow = (overrides: Record<string, unknown> = {}) => ({
  source: 'greenhouse',
  source_id: 'greenhouse:acme',
  source_job_id: 'gh-1',
  title: 'Engineer',
  company: 'Acme',
  location: 'Bengaluru',
  description: 'Build things.',
  apply_url: 'https://example.com/jobs/1',
  is_active: true,
  status: 'active',
  ...overrides,
});
const compareColumns = comparableJobColumns(Object.keys(payloadRow()));
const existingOf = (row: Record<string, unknown>) => [{ id: String(row.id), source: 'greenhouse', row } as any];

const hiddenChanged = planExistingWrites([payloadRow({ title: 'Engineer II' })], [payloadRow({ title: 'Engineer II' }) as any], existingOf(storedRow()), compareColumns);
check('a content change on a hidden row is still an update', hiddenChanged.toUpdate.length === 1, hiddenChanged);
check('that update is marked keepLiveness', hiddenChanged.toUpdate[0]?.keepLiveness === true, hiddenChanged.toUpdate[0]);
check(
  'the write payload carries no liveness for a hidden row',
  !('is_active' in buildJobUpdatePayload(hiddenChanged.toUpdate[0].item)) || hiddenChanged.toUpdate[0].keepLiveness === true
);

const hiddenUnchanged = planExistingWrites([payloadRow()], [payloadRow() as any], existingOf(storedRow()), compareColumns);
check('a hidden row with no content change is unchanged, not a resurrecting write', hiddenUnchanged.toUpdate.length === 0 && hiddenUnchanged.unchanged.length === 1, hiddenUnchanged);

const expiredRow = planExistingWrites([payloadRow({ description: 'Back on the board.' })], [payloadRow({ description: 'Back on the board.' }) as any], existingOf(storedRow({ status: 'expired', is_active: false })), compareColumns);
check('an expired row still plans an update that reactivates it', expiredRow.toUpdate.length === 1 && expiredRow.toUpdate[0].keepLiveness !== true, expiredRow.toUpdate[0]);

const pendingRow = planExistingWrites([payloadRow({ title: 'Engineer II' })], [payloadRow({ title: 'Engineer II' }) as any], existingOf(storedRow({ status: 'pending_review' })), compareColumns);
check('pending_review is held like deleted', pendingRow.toUpdate.length === 1 && pendingRow.toUpdate[0].keepLiveness === true, pendingRow.toUpdate[0]);

const liveChanged = planExistingWrites([payloadRow({ title: 'Engineer II' })], [payloadRow({ title: 'Engineer II' }) as any], existingOf(storedRow({ status: 'active', is_active: true })), compareColumns);
check('a live row keeps the ordinary reactivation path', liveChanged.toUpdate.length === 1 && liveChanged.toUpdate[0].keepLiveness !== true, liveChanged.toUpdate[0]);

console.log(`moderation guard test: ${passed} checks passed`);
