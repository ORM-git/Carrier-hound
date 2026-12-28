/**
 * Per-source staleness windows in the unseen expiry rule (28 Dec 2026).
 *
 * The window is a parameter: a board read whole and often may lose a row after 72 hours unseen, a board read rarely
 * keeps 7 days. What these cells pin, in order of what would go wrong without them:
 *
 *   1. Flag off, or a config with a number missing, judges every row by the single cutoff. A window that looks shipped
 *      while nothing is judged by it is the failure this file exists to catch.
 *   2. A healthy board's row inside the short window is preserved, and one outside it expires with the window named in
 *      the reason, so a dry run can show which rows the short window reached.
 *   3. The freshness shield moves with the window. A 72-hour rule whose shield still measured 7 days would preserve
 *      every row the window was meant to reach.
 *   4. A row that cannot be attributed to a board keeps today's reach. The conservative direction, and the one main
 *      asked for in the code rather than in a comment.
 *   5. The candidate read reaches the widest window. A row outside the single cutoff is never selected, so a shorter
 *      window would reach no row at all.
 *
 * Run: npx tsx scripts/test-cleanup-per-source-window.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { decideExpiry } from './cleanup';
import {
  boardReadStats,
  buildStalenessWindows,
  cutoffIso,
  isHealthyBoard,
  readStalenessWindowConfig,
  widestWindowHours,
  HEALTHY_MAX_MEAN_GAP_HOURS_VAR,
  HEALTHY_MIN_COMPLETE_READS_VAR,
  HEALTHY_WINDOW_HOURS_VAR,
  SLOW_WINDOW_HOURS_VAR,
  STALENESS_WINDOW_FLAG,
  type StalenessWindowConfig,
} from '../src/lib/ingestion/stalenessWindow';
import type { BoardRead } from '../src/lib/ingestion/readAcceptance';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const NOW = '2026-12-28T06:00:00.000Z';
const HOUR = 3600000;
const CONFIG: StalenessWindowConfig = { healthyHours: 72, slowHours: 168, minCompleteReads: 6, maxMeanGapHours: 30 };

function reads(source: string, board: string, count: number, gapHours: number, complete = true): BoardRead[] {
  const out: BoardRead[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      source,
      board,
      complete,
      completenessReason: complete ? 'all_pages_ok_total_matches' : 'total_mismatch',
      finishedAt: new Date(Date.parse(NOW) - i * gapHours * HOUR).toISOString(),
    });
  }
  return out;
}

// A board read whole every 12 hours for three days: healthy. A board read twice, 96 hours apart: slow.
const EVIDENCE: BoardRead[] = [...reads('greenhouse', 'acme', 7, 12), ...reads('greenhouse', 'slow', 2, 96)];
const windows = buildStalenessWindows(EVIDENCE, CONFIG);

// 1. The config gate: nothing is judged by a window nobody configured.
const off = readStalenessWindowConfig({});
check('flag off means no config and no complaint', off.config === null && off.problem === null, off);

const partial = readStalenessWindowConfig({ [STALENESS_WINDOW_FLAG]: 'true', [HEALTHY_WINDOW_HOURS_VAR]: '72' });
check('flag on with numbers missing refuses and names them', partial.config === null && /SLOW_WINDOW_HOURS/.test(partial.problem ?? '') && /MIN_COMPLETE_READS/.test(partial.problem ?? ''), partial);

const inverted = readStalenessWindowConfig({
  [STALENESS_WINDOW_FLAG]: 'true',
  [HEALTHY_WINDOW_HOURS_VAR]: '200',
  [SLOW_WINDOW_HOURS_VAR]: '168',
  [HEALTHY_MIN_COMPLETE_READS_VAR]: '6',
  [HEALTHY_MAX_MEAN_GAP_HOURS_VAR]: '30',
});
check('a healthy window longer than the slow one is refused', inverted.config === null && /longer than the slow one/.test(inverted.problem ?? ''), inverted);

const full = readStalenessWindowConfig({
  [STALENESS_WINDOW_FLAG]: 'true',
  [HEALTHY_WINDOW_HOURS_VAR]: '72',
  [SLOW_WINDOW_HOURS_VAR]: '168',
  [HEALTHY_MIN_COMPLETE_READS_VAR]: '6',
  [HEALTHY_MAX_MEAN_GAP_HOURS_VAR]: '30',
});
check('all four numbers parse into the config', full.config !== null && full.config.healthyHours === 72 && full.config.slowHours === 168 && full.config.minCompleteReads === 6 && full.config.maxMeanGapHours === 30, full);

check('the flag is on only when it says exactly true', readStalenessWindowConfig({ [STALENESS_WINDOW_FLAG]: 'yes', [HEALTHY_WINDOW_HOURS_VAR]: '72', [SLOW_WINDOW_HOURS_VAR]: '168', [HEALTHY_MIN_COMPLETE_READS_VAR]: '6', [HEALTHY_MAX_MEAN_GAP_HOURS_VAR]: '30' }).config === null);

// 2. Classification.
const stats = boardReadStats(EVIDENCE);
const acme = stats.get('greenhouse:acme');
const slow = stats.get('greenhouse:slow');
check('seven reads 12h apart is a 12h mean gap', acme?.completeReads === 7 && Math.round(acme?.meanGapHours ?? -1) === 12, acme);
check('two reads 96h apart is a 96h mean gap', slow?.completeReads === 2 && Math.round(slow?.meanGapHours ?? -1) === 96, slow);
check('the healthy board is classified healthy', isHealthyBoard(acme, CONFIG));
check('the slow board is not', !isHealthyBoard(slow, CONFIG));
check('a board with fewer complete reads than the minimum is not healthy even at a good gap', !isHealthyBoard(boardReadStats(reads('gh', 'b', 3, 12)).get('gh:b'), CONFIG));
check('a board read often but with a 48h gap is not healthy', !isHealthyBoard(boardReadStats(reads('gh', 'c', 8, 48)).get('gh:c'), CONFIG));
check('an unknown board is not healthy', !isHealthyBoard(undefined, CONFIG));

const incomplete = boardReadStats(reads('gh', 'd', 5, 6, false));
check('incomplete reads do not count toward cadence', (incomplete.get('gh:d')?.completeReads ?? 0) === 0, incomplete.get('gh:d') ?? 'no entry');

// 3. The index, and the null that means "keep today's reach".
check('a healthy board gets the short window', windows({ source_id: 'greenhouse:acme' })?.hours === 72, windows({ source_id: 'greenhouse:acme' }));
check('a slow board gets the long one', windows({ source_id: 'greenhouse:slow' })?.hours === 168, windows({ source_id: 'greenhouse:slow' }));
check('the dash spelling resolves to the same board', windows({ source_id: 'greenhouse-acme' })?.hours === 72, windows({ source_id: 'greenhouse-acme' }));
check('a row with no source_id gets no window at all', windows({ source_id: null }) === null);
check('a row whose source_id cannot be split gets no window at all', windows({ source_id: '' }) === null);

check('the widest window is the slow one', widestWindowHours(CONFIG, 168) === 168 && widestWindowHours(CONFIG, 336) === 336 && widestWindowHours(null, 168) === 168);
check('a slow window longer than the fallback wins', widestWindowHours({ ...CONFIG, slowHours: 200 }, 168) === 200);
check('cutoffIso subtracts hours', cutoffIso(NOW, 72) === '2026-12-25T06:00:00.000Z', cutoffIso(NOW, 72));

// 4. decideExpiry with and without the index.
const ctxBase = {
  nowIso: NOW,
  unseenCutoff: cutoffIso(NOW, 168),
  postedCutoff: cutoffIso(NOW, 45 * 24),
  usablePostedFloor: cutoffIso(NOW, 400 * 24),
  skipUnseenCheck: false,
  unseenExpiryDays: 7,
  maxPostedDays: 45,
  isUsablePostedAt: () => false,
  readAcceptance: () => 'complete' as const,
};

const row = (sourceId: string | null, seenHoursAgo: number) => ({
  id: 'j1',
  source: 'greenhouse',
  source_id: sourceId,
  last_seen_at: cutoffIso(NOW, seenHoursAgo),
});

const healthy80 = decideExpiry(row('greenhouse:acme', 80), { ...ctxBase, stalenessWindows: windows });
check('a healthy board row 80h unseen expires on the 72h window', healthy80.expire === true, healthy80);
check('and the reason names the window, so a dry run can show it', /72h healthy window/.test(healthy80.reason), healthy80.reason);

const healthy60 = decideExpiry(row('greenhouse:acme', 60), { ...ctxBase, stalenessWindows: windows });
check('the same board 60h unseen is preserved', healthy60.expire === false, healthy60);

const slow80 = decideExpiry(row('greenhouse:slow', 80), { ...ctxBase, stalenessWindows: windows });
check('a slow board row 80h unseen is preserved by its 7-day window', slow80.expire === false, slow80);

const flagOff80 = decideExpiry(row('greenhouse:acme', 80), ctxBase);
check('with no index the same row is preserved by the single cutoff', flagOff80.expire === false, flagOff80);
const flagOff200 = decideExpiry(row('greenhouse:acme', 200), ctxBase);
check('with no index a row past the single cutoff expires and the reason reads as the old 7-day rule', flagOff200.expire === true && /7d unseen/.test(flagOff200.reason), flagOff200);

const unattributed = decideExpiry(row(null, 80), { ...ctxBase, stalenessWindows: windows });
check("an unattributable row keeps today's reach, not the short window", unattributed.expire === false, unattributed);

const unproven = decideExpiry(row('greenhouse:acme', 80), { ...ctxBase, stalenessWindows: windows, readAcceptance: () => 'unproven' as const });
check('the read-acceptance gate still gates the short window', unproven.expire === false && unproven.preserved === true, unproven);

const beyond = decideExpiry(row('greenhouse:acme', 200), { ...ctxBase, stalenessWindows: windows });
check('a healthy board row past the slow window expires too', beyond.expire === true, beyond);

const skipped = decideExpiry(row('greenhouse:acme', 80), { ...ctxBase, stalenessWindows: windows, skipUnseenCheck: true });
check('skipUnseenCheck still wins over every window', skipped.expire === false, skipped);

// 5. The pass itself: the candidate read must reach the widest window, and the shield must move with the row.
const src = fs.readFileSync(path.join(process.cwd(), 'scripts', 'cleanup.ts'), 'utf8');
check('the candidate read uses the widest window, not the single cutoff', /unseenCutoff: candidateUnseenCutoff/.test(src) && /const candidateUnseenHours = widestWindowHours\(/.test(src));
check('the evidence read uses the same widest cutoff', /loadBoardReads\(supabase, expiredJobs, candidateUnseenCutoff\)/.test(src));
check('the unseen rule consults the row window', /const rowWindow = ctx\.stalenessWindows \? ctx\.stalenessWindows\(job\) : null;/.test(src));
check('the freshness shield inside the unseen rule moves with it', /unseenExpiryAllowed\(verdict\) && !freshSighting\(job, rowCtx\)/.test(src));
check('the window index is handed to every decision', /stalenessWindows,\n\s+boardSeen, boardSeenNow: nowIso,/.test(src));
check('the rule 1 and rule 3 shields still read the single cutoff, so the card stays the unseen rule', (src.match(/freshSighting\(job, ctx\)/g) ?? []).length === 2, (src.match(/freshSighting\(job, ctx\)/g) ?? []).length);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
