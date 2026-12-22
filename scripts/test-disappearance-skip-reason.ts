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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { disappearanceSkipReason, expireDisappeared, runRecordSummary, writeIngestReport } from './ingest';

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

// --- the decision survives the run -------------------------------------------------------------------------------
// 22 Dec: a run that declines to judge four hundred boards and a run that found nothing to expire produced the same
// record. The skipped boards now ride on the run row and in the artifact, and the count is visible without being a
// verdict - declining is correct behaviour, so it must not turn a run red.
async function reportCells() {
  const checks: any[] = [
    { sourceId: 'greenhouse:skipped', atsType: 'greenhouse', target: 'skipped', companyName: 'Skipped', companyId: null, returned: new Set<string>(), skipReason: 'incomplete' },
    { sourceId: 'greenhouse:quiet', atsType: 'greenhouse', target: 'quiet', companyName: 'Quiet', companyId: null, returned: new Set<string>(), skipReason: 'empty' },
  ];
  const fake: any = { from: () => ({ select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }) };
  const result = await expireDisappeared(fake, checks);
  assert.deepStrictEqual(result.skipped.map((row) => row.source_key), ['greenhouse:skipped'], 'only the untrustworthy listing is carried, not the quiet board');
  assert.strictEqual(result.skipped[0].reason, 'incomplete');

  const summary = runRecordSummary({
    sources: [{ blocked: 0, contended: 0 } as any],
    totalFailed: 0,
    totalWarnings: 0,
    writeErrorBudgetExceeded: false,
    expirySkipped: result.skipped,
  } as any);
  assert.strictEqual(summary.expiry_skipped, 1, 'the run summary counts the boards it declined to judge');
  assert.strictEqual(summary.warnings, 0, 'and declining adds no warning');
  assert.deepStrictEqual(summary.warning_reasons, [], 'and no warning reason: it is correct behaviour, not a fault');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'expiry-skip-'));
  const reportSummary: any = {
    startedAt: '2026-12-22T00:00:00.000Z', completedAt: '2026-12-22T00:01:00.000Z', durationSeconds: 60, dryRun: true,
    totalFetched: 0, totalInserted: 0, totalUpdated: 0, totalUnchanged: 0, totalSkipped: 0,
    totalDuplicateSkipped: 0, totalWarnings: 0, totalFailed: 0, totalBlocked: 0,
    sources: [], expirySkipped: result.skipped,
  };
  const progress: any = {
    shard_id: 3, slice_size: 0, next_index: 0, order: 'config', sources_attempted: 0, sources_with_rows: 0, sources_with_write: 0,
    sources_left: 0, jobs_fetched: 0, jobs_written: 0, stopped_by: null, complete: true,
  };
  const jsonPath = writeIngestReport(reportSummary, progress, dir);
  const artifact = JSON.parse(fs.readFileSync(jsonPath as string, 'utf8'));
  assert.strictEqual(artifact.totals.expiry_skipped, 1, 'the artifact totals carry the count');
  const md = fs.readFileSync(path.join(dir, 'reports', 'ingest-report.md'), 'utf8');
  assert.ok(md.includes('expiry declined: 1 board(s)'), 'the markdown says so in one line');
  assert.ok(md.includes('greenhouse:skipped'), 'and names the board');
  fs.rmSync(dir, { recursive: true, force: true });
}

reportCells()
  .then(() => console.log('disappearance skip reason test: 7 + 8 checks passed'))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
