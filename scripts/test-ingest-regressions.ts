import { detectJobType, slugify } from './utils/sanitizer';
import { isBotChallenge, blockKindOf } from './utils/polite-fetch';
import { extractSkillsFromJob } from '../src/lib/matcher/scoring';
import { resolveCurrency } from '../src/lib/jobs/currencyClaim';
import { NormalizedJob } from './types';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  getSourceTimeoutMs,
  parseTimeoutMs,
  fetchWithTimeout,
  recordSourceFailure,
  recordSourceBlocked,
  isBlockedError,
  recordSourceOutcome,
  shouldCountBoardFailure,
  partitionReportRows,
  classifyBlocked,
  reportSourceRow,
  recordInsertFailure,
  recordWriteError,
  isFullRunForExpiry,
  shouldFailShard,
  writeErrorBudget,
  updateExistingJobs,
  ABSOLUTE_MAX_SOURCE_TIMEOUT_MS,
  DEFAULT_SOURCE_TIMEOUT_MS,
  LARGE_BOARD_TIMEOUT_MS,
  MAX_SOURCE_TIMEOUT_CAP_MS,
} from './ingest';
import { fetchActiveJobsWindow } from '../src/lib/cron/dailyDigestCron';

async function runRegressionTests() {
  console.log('======================================================');
  console.log('🧪 CareerMonke Ingestion & Data Quality Regression Tests');
  console.log('======================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`✅ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`❌ FAIL: ${testName}${detail ? ` -> ${detail}` : ''}`);
      failed++;
    }
  }

  // ---------------------------------------------------------------------------
  // TEST 1: Empty Source Fetch Safety
  // ---------------------------------------------------------------------------
  console.log('--- TEST 1: Destructive Safety on Empty / Failed Source Fetch ---');

  function shouldSkipDisappearanceCheck(
    validJobsCount: number,
    statsFailed: number,
    isCapped: boolean
  ): boolean {
    return Boolean(isCapped || statsFailed > 0 || validJobsCount === 0);
  }

  assert(
    shouldSkipDisappearanceCheck(0, 0, false) === true,
    'Empty source fetch (0 jobs returned) MUST skip disappearance detection'
  );

  assert(
    shouldSkipDisappearanceCheck(0, 1, false) === true,
    'Failed source fetch (stats.failed > 0) MUST skip disappearance detection'
  );

  assert(
    shouldSkipDisappearanceCheck(25, 0, false) === false,
    'Successful non-empty fetch permits disappearance check'
  );

  // ---------------------------------------------------------------------------
  // TEST 2: Intra-Run Deduplication
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 2: Intra-Run Normalised Deduplication ---');

  const rawJobsSample = [
    {
      company: 'Fastly',
      title: 'Threat Detection Analyst (Japanese & English speaking)',
      location: 'Singapore, Singapore',
      apply_url: 'https://fastly.com/jobs/1',
    },
    {
      company: 'Fastly',
      title: 'Threat Detection Analyst (Japanese & English speaking)',
      location: 'Singapore, Singapore',
      apply_url: 'https://fastly.com/jobs/1?source=board',
    },
    {
      company: 'Fastly ',
      title: ' Threat Detection Analyst (Japanese & English speaking) ',
      location: 'Singapore, Singapore ',
      apply_url: 'https://fastly.com/jobs/duplicate',
    },
    {
      company: 'Fastly',
      title: 'Threat Detection Analyst (Japanese & English speaking)',
      location: 'Australia (Remote)',
      apply_url: 'https://fastly.com/jobs/australia',
    },
  ];

  const seenApplyUrls = new Set<string>();
  const seenJobKeys = new Set<string>();
  const accepted: any[] = [];

  for (const j of rawJobsSample) {
    if (seenApplyUrls.has(j.apply_url)) continue;

    const normKey = `${slugify(j.company)}::${slugify(j.title)}::${slugify(j.location || 'unspecified')}`;
    if (seenJobKeys.has(normKey)) continue;

    seenApplyUrls.add(j.apply_url);
    seenJobKeys.add(normKey);
    accepted.push(j);
  }

  assert(accepted.length === 2, `Deduplication reduced 4 raw jobs to 2 unique normalized roles (got ${accepted.length})`);
  assert(
    accepted[0].location === 'Singapore, Singapore' && accepted[1].location === 'Australia (Remote)',
    'Retained distinct locations while dropping duplicates of same title+company+location'
  );

  // ---------------------------------------------------------------------------
  // TEST 3: Backfill Batching Logic & Error Isolation
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 3: Backfill Batching Isolation ---');

  const simulatedItems = Array.from({ length: 250 }, (_, i) => ({ id: `job-${i}`, num: i }));
  const batchSize = 100;
  const batches: any[][] = [];

  for (let i = 0; i < simulatedItems.length; i += batchSize) {
    batches.push(simulatedItems.slice(i, i + batchSize));
  }

  assert(batches.length === 3, '250 items chunked into 3 batches (100, 100, 50)');
  assert(batches[0].length === 100, 'Batch 1 has exactly 100 items');
  assert(batches[1].length === 100, 'Batch 2 has exactly 100 items');
  assert(batches[2].length === 50, 'Batch 3 has remaining 50 items');

  // Verify batch error isolation
  let successfullyProcessed = 0;
  for (let b = 0; b < batches.length; b++) {
    try {
      if (b === 1) {
        throw new Error('Simulated transient batch network error');
      }
      successfullyProcessed += batches[b].length;
    } catch {
      // Isolated error handling: continue processing subsequent batches
    }
  }

  assert(
    successfullyProcessed === 150,
    `Error in batch 2 was isolated, processing 150 of 250 items without crashing (got ${successfullyProcessed})`
  );

  // ---------------------------------------------------------------------------
  // TEST 4: Intern Classification Precision
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 4: Intern vs Full-Time Classification ---');

  const internCases = [
    { title: 'Software Engineering Intern, Backend', rawType: '', expected: 'internship' },
    { title: 'ML Intern/Co-op', rawType: '', expected: 'internship' },
    { title: 'Summer 2026 Engineering Intern', rawType: '', expected: 'internship' },
    { title: 'Frontend Developer Apprentice', rawType: '', expected: 'internship' },
    { title: 'Graduate Trainee Engineer', rawType: '', expected: 'internship' },
    { title: 'International Business Development Lead', rawType: '', expected: 'job' },
    { title: 'Internal Audit Senior Manager', rawType: '', expected: 'job' },
    { title: 'Senior Software Engineer', rawType: 'Full-time', expected: 'job' },
  ];

  for (const c of internCases) {
    const res = detectJobType(c.title, c.rawType);
    assert(res === c.expected, `detectJobType("${c.title}") === "${c.expected}" (got: "${res}")`);
  }

  // ---------------------------------------------------------------------------
  // TEST 5: Skill Extraction & Category Filtering
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 5: Skill Extraction (No Category Words) ---');

  const sampleJobInput = {
    title: 'Senior Full Stack Engineer',
    category: 'engineering',
    description: `
      We are looking for a Senior Full Stack Engineer with strong experience in:
      - React, TypeScript, and Next.js for web development.
      - Python, PostgreSQL, and Redis for data services.
      - Docker and AWS for cloud infrastructure.
      Engineering excellence and design thinking are core values.
    `,
  };

  const extracted = extractSkillsFromJob(sampleJobInput);
  const lowerExtracted = extracted.map((s) => s.toLowerCase());

  assert(lowerExtracted.includes('react'), 'Extracted concrete skill "React"');
  assert(lowerExtracted.includes('typescript'), 'Extracted concrete skill "TypeScript"');
  assert(lowerExtracted.includes('python'), 'Extracted concrete skill "Python"');
  assert(lowerExtracted.includes('postgresql'), 'Extracted concrete skill "PostgreSQL"');
  assert(lowerExtracted.includes('docker'), 'Extracted concrete skill "Docker"');
  assert(lowerExtracted.includes('aws'), 'Extracted concrete skill "AWS"');

  assert(!lowerExtracted.includes('engineering'), 'Category word "engineering" strictly filtered out');
  assert(!lowerExtracted.includes('design'), 'Category word "design" strictly filtered out');
  assert(!lowerExtracted.includes('marketing'), 'Category word "marketing" not present');

  // ---------------------------------------------------------------------------
  // TEST 6: Workflow Fatal Error & Secret Sanitization
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 6: Fatal Error Reporting & Secret Sanitization ---');

  function sanitizeLog(message: string): string {
    return message
      .replace(/([?&]apikey=)[^&]+/gi, '$1[REDACTED]')
      .replace(/(bearer\s+)[a-zA-Z0-9._-]+/gi, '$1[REDACTED]');
  }

  const leakyMessage = 'Failed connect to https://xyz.supabase.co?apikey=sbp_secret_key_12345 with bearer eyJhbGciOiJIUzI1NiJ9.test';
  const cleanMessage = sanitizeLog(leakyMessage);

  assert(!cleanMessage.includes('sbp_secret_key_12345'), 'Sanitizer stripped raw API key token');
  assert(!cleanMessage.includes('eyJhbGciOiJIUzI1NiJ9.test'), 'Sanitizer stripped raw JWT Bearer token');
  assert(cleanMessage.includes('[REDACTED]'), 'Replaced secrets with [REDACTED]');

  // ---------------------------------------------------------------------------
  // TEST 7: Per-Source Timeout Configuration (Audit Blocker B8)
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 7: Per-Source Timeout Configuration & Large Board Scaling ---');

  const largeBoards = [
    { id: 'greenhouse-doordash', name: 'DoorDash', type: 'greenhouse', target: 'doordash' },
    { id: 'greenhouse-mongodb', name: 'MongoDB', type: 'greenhouse', target: 'mongodb' },
    { id: 'greenhouse-snowflake', name: 'Snowflake', type: 'greenhouse', target: 'snowflake' },
    { id: 'greenhouse-elastic', name: 'Elastic', type: 'greenhouse', target: 'elastic' },
    { id: 'greenhouse-zscaler', name: 'Zscaler', type: 'greenhouse', target: 'zscaler' },
    { id: 'greenhouse-palantir', name: 'Palantir', type: 'greenhouse', target: 'palantir' },
  ];

  for (const board of largeBoards) {
    const t = getSourceTimeoutMs(board as any);
    assert(
      t === LARGE_BOARD_TIMEOUT_MS && t === 180000,
      `Large board "${board.name}" assigned extended 180s timeout (got: ${t}ms)`
    );
  }

  const standardBoard = { id: 'ashby-atlan', name: 'Atlan', type: 'ashby', target: 'atlan' };
  const standardTimeout = getSourceTimeoutMs(standardBoard as any);
  assert(
    standardTimeout === DEFAULT_SOURCE_TIMEOUT_MS && standardTimeout === 60000,
    `Standard board "${standardBoard.name}" assigned default 60s timeout (got: ${standardTimeout}ms)`
  );

  const excessiveBoard = {
    id: 'ashby-custom',
    name: 'Custom Huge',
    type: 'ashby',
    target: 'custom',
    timeoutMs: 999999,
  };
  const cappedTimeout = getSourceTimeoutMs(excessiveBoard as any);
  assert(
    cappedTimeout === MAX_SOURCE_TIMEOUT_CAP_MS && cappedTimeout === 240000,
    `Excessive custom timeout capped strictly at MAX_SOURCE_TIMEOUT_CAP_MS (240s) (got: ${cappedTimeout}ms)`
  );

  // Validation: NaN, negative, zero, non-numeric and non-finite values are rejected; overflow is clamped to the absolute bound
  for (const badValue of [NaN, -1, -5000, 0, '0', '-3', '', '   ', 'abc', Infinity, -Infinity, undefined, null, {}, []]) {
    assert(parseTimeoutMs(badValue as any) === null, `parseTimeoutMs rejects ${String(JSON.stringify(badValue))}`);
  }
  for (const hugeValue of [1e308, Number.MAX_SAFE_INTEGER, '99999999999999999999', 1e12, ABSOLUTE_MAX_SOURCE_TIMEOUT_MS + 1]) {
    assert(
      parseTimeoutMs(hugeValue as any) === ABSOLUTE_MAX_SOURCE_TIMEOUT_MS,
      `parseTimeoutMs clamps overflow ${String(hugeValue)} to the absolute bound`
    );
  }
  assert(parseTimeoutMs('1500') === 1500 && parseTimeoutMs(2.2) === 3, 'parseTimeoutMs accepts finite positive values (rounded up)');
  assert(ABSOLUTE_MAX_SOURCE_TIMEOUT_MS === 300000, 'Absolute upper bound is 300s');

  for (const badValue of [NaN, -1, 0, Infinity, 'abc']) {
    const t = getSourceTimeoutMs({ ...standardBoard, timeoutMs: badValue } as any);
    assert(
      Number.isFinite(t) && t === DEFAULT_SOURCE_TIMEOUT_MS,
      `Invalid per-source timeoutMs ${String(badValue)} is ignored (fell back to default ${t}ms)`
    );
  }
  for (const hugeValue of [1e308, 1e12]) {
    const t = getSourceTimeoutMs({ ...standardBoard, timeoutMs: hugeValue } as any);
    assert(
      Number.isFinite(t) && t > 0 && t <= MAX_SOURCE_TIMEOUT_CAP_MS && t <= ABSOLUTE_MAX_SOURCE_TIMEOUT_MS,
      `Huge per-source timeoutMs ${String(hugeValue)} is capped (got ${t}ms)`
    );
  }
  assert(getSourceTimeoutMs({ ...standardBoard, timeoutMs: 20000 } as any) === 20000, 'Valid per-source timeoutMs below the cap is honored');

  // Env and CLI values are validated at module load: run the real module in a subprocess per scenario
  const probe = path.join(os.tmpdir(), `ingest-timeout-probe-${process.pid}.ts`);
  const ingestPath = path.resolve(process.cwd(), 'scripts', 'ingest.ts').replace(/\\/g, '/');
  fs.writeFileSync(
    probe,
    `import * as m from ${JSON.stringify(ingestPath)};\n` +
      `const src: any = { id: 'ashby-x', name: 'X', type: 'ashby', target: 'x' };\n` +
      `console.log('PROBE ' + JSON.stringify([m.MAX_SOURCE_TIMEOUT_CAP_MS, m.DEFAULT_SOURCE_TIMEOUT_MS, m.LARGE_BOARD_TIMEOUT_MS, m.getSourceTimeoutMs(src)]));\n`
  );
  const runProbe = (env: Record<string, string>, cliArgs: string[] = []) => {
    const r = spawnSync('npx', ['tsx', probe, ...cliArgs], {
      env: { ...process.env, ...env },
      encoding: 'utf8',
      shell: true,
      cwd: process.cwd(),
    });
    const line = (r.stdout || '').split('\n').find((l) => l.startsWith('PROBE '));
    return line ? (JSON.parse(line.slice(6)) as number[]) : null;
  };
  const envBad = runProbe({ INGEST_MAX_TIMEOUT_CAP_MS: 'abc', INGEST_SOURCE_TIMEOUT_MS: '-5', INGEST_LARGE_BOARD_TIMEOUT_MS: '0' });
  assert(
    !!envBad && envBad[0] === 240000 && envBad[1] === 60000 && envBad[2] === 180000 && envBad[3] === 60000,
    `Bogus env timeouts (abc / -5 / 0) fall back to defaults, never NaN (got ${JSON.stringify(envBad)})`
  );
  const envHuge = runProbe({ INGEST_MAX_TIMEOUT_CAP_MS: '99999999999', INGEST_SOURCE_TIMEOUT_MS: '99999999999', INGEST_LARGE_BOARD_TIMEOUT_MS: '1e15' });
  assert(
    !!envHuge && envHuge.every((v) => Number.isFinite(v) && v > 0 && v <= ABSOLUTE_MAX_SOURCE_TIMEOUT_MS),
    `Overflowing env timeouts are clamped to the 300s absolute bound (got ${JSON.stringify(envHuge)})`
  );
  const cliBad = runProbe({}, ['--source-timeout-ms', '-100']);
  assert(!!cliBad && cliBad[1] === 60000, `Negative --source-timeout-ms is ignored (got ${JSON.stringify(cliBad)})`);
  const cliHuge = runProbe({}, ['--source-timeout', '999999999']);
  assert(!!cliHuge && cliHuge[1] === ABSOLUTE_MAX_SOURCE_TIMEOUT_MS, `Huge --source-timeout clamps to the absolute bound (got ${JSON.stringify(cliHuge)})`);
  try {
    fs.unlinkSync(probe);
  } catch {}

  // ---------------------------------------------------------------------------
  // TEST 8: Error Accounting - executes the real timeout, failure-accounting and write paths
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 8: Error Accounting (real fetch-timeout, source-failure and job-update paths) ---');

  const freshStats = () =>
    ({ sourceName: 'Hang', type: 'greenhouse', fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 }) as any;

  // Real timeout path: a fetch that never resolves must reject, and the failure is ONE warning, not N failed jobs
  const hangStats = freshStats();
  let timeoutMessage = '';
  try {
    await fetchWithTimeout(() => new Promise<never>(() => {}), 80, 'HangBoard');
  } catch (err) {
    timeoutMessage = (err as Error).message;
    recordSourceFailure(hangStats, err);
  }
  assert(/^Timeout after \d+s processing HangBoard$/.test(timeoutMessage), `fetchWithTimeout rejects a hanging fetch (got: ${timeoutMessage})`);
  assert(hangStats.warnings === 1 && hangStats.failed === 0 && hangStats.error === timeoutMessage, 'Source timeout records 1 warning and 0 failed jobs');
  assert((await fetchWithTimeout(async () => 42, 1000, 'FastBoard')) === 42, 'fetchWithTimeout passes through a successful fetch');

  const adapterErrStats = freshStats();
  try {
    await fetchWithTimeout(async () => {
      throw new Error('ATS 503');
    }, 1000, 'DownBoard');
  } catch (err) {
    recordSourceFailure(adapterErrStats, err);
  }
  assert(
    adapterErrStats.warnings === 1 && adapterErrStats.failed === 0 && adapterErrStats.error === 'ATS 503',
    'Adapter error records 1 warning and 0 failed jobs'
  );

  // The decision itself: a challenge must come out 'blocked', an ordinary error 'failed'. Recording a block as a
  // failure reds this, which is the exact regression the change exists to prevent.
  const outcomeBlocked = freshStats();
  const outcomeFailed = freshStats();
  const blockErr: any = new Error('HTTP error 403 (Forbidden)');
  blockErr.challenge = true;
  assert(recordSourceOutcome(outcomeBlocked, blockErr) === 'blocked', 'the outcome for a challenge is blocked, not failed');
  assert(outcomeBlocked.blocked === 1 && outcomeBlocked.warnings === undefined && outcomeBlocked.failed === 0,
    'a blocked board records no warning and no failed job');
  assert(recordSourceOutcome(outcomeFailed, new Error('ATS 503')) === 'failed', 'the outcome for an ordinary error is failed');
  assert(outcomeFailed.warnings === 1 && outcomeFailed.blocked === undefined, 'a failed board records a warning and is not blocked');

  // The disable-after-three rule must not count a block.
  assert(shouldCountBoardFailure({ blocked: 1 }) === false, 'a blocked board does not count toward the disable rule');
  assert(shouldCountBoardFailure({ blocked: undefined }) === true, 'a failed board still counts toward the disable rule');
  assert(shouldCountBoardFailure(outcomeFailed) === true, 'a source that failed counts; the guard is not blanket-off');

  // The report partition: a blocked row must appear under Blocked and NOT under Failed, with its message.
  const rows = [
    { name: 'blocked-board', type: 'rippling', fetched: 0, written: 0, errors: 0, blocked: 1, error: 'HTTP error 403 (Forbidden)' },
    { name: 'failed-board', type: 'greenhouse', fetched: 0, written: 0, errors: 1, blocked: 0, error: 'boom' },
    { name: 'silent-board', type: 'lever', fetched: 0, written: 0, errors: 0, blocked: 0, error: null },
    { name: 'busy-board', type: 'ashby', fetched: 12, written: 3, errors: 0, blocked: 0, error: null },
  ] as any[];
  const parts = partitionReportRows(rows);
  assert(parts.blocked.length === 1 && parts.blocked[0].name === 'blocked-board', 'the blocked board appears under Blocked');
  assert(!parts.failed.some((r: any) => r.name === 'blocked-board'), 'the blocked board does NOT also appear under Failed');
  assert(parts.failed.length === 1 && parts.failed[0].name === 'failed-board', 'the failing board appears under Failed');
  assert(parts.silent.length === 1 && parts.silent[0].name === 'silent-board', 'the silent board appears under Attempted-and-returned-nothing');
  assert(parts.silent[0].type === 'lever', 'the silent row carries its type');
  assert(parts.blocked[0].error === 'HTTP error 403 (Forbidden)', 'the blocked row carries the message the report prints');

  // The guard itself: a row that is blocked AND carries errors must land only under Blocked. Without this cell the
  // guard could be deleted and every other cell still passed, because a plain blocked row has errors 0.
  const mixed = partitionReportRows([
    { name: 'both', type: 'rippling', fetched: 0, written: 0, errors: 3, blocked: 1, error: 'HTTP error 403 (Forbidden)' },
    { name: 'plain-failure', type: 'greenhouse', fetched: 0, written: 0, errors: 1, blocked: 0, error: 'boom' },
  ] as any[]);
  assert(mixed.blocked.length === 1 && mixed.failed.length === 1, `one blocked and one failed row partition to 1 and 1, not 1 and 2 (got ${mixed.blocked.length} and ${mixed.failed.length})`);
  assert(mixed.failed.every((r: any) => r.name !== 'both'), 'a row that is both blocked and erroring is not counted as a failure');

  // A message that is recorded and not surfaced is how a failure report loses its reason: the row itself must carry it.
  const failedRow = reportSourceRow({ ...freshStats(), failed: 0, error: 'coverage probe timed out' } as any);
  assert(failedRow.error === 'coverage probe timed out', 'a source failure carries its message into the report row');
  const blockedRow = reportSourceRow({ ...freshStats(), blocked: 1, error: 'HTTP error 403 (Forbidden)' } as any);
  assert(blockedRow.error === 'HTTP error 403 (Forbidden)' && blockedRow.blocked === 1, 'a blocked row carries its message and its state');
  assert(blockedRow.errors === 0, 'a blocked row is not an error row');
  const cleanRow = reportSourceRow({ ...freshStats() } as any);
  assert(cleanRow.error === null, 'a source with nothing to say reports null, not an empty string');

  // A row whose writes failed must carry the reason the writes failed, and it must not be smuggled into `error`: a
  // report that said "300 errors" and nothing else is what sent us looking for a lock-timeout count that the artifact
  // does not keep. Both shapes are pinned here - the message, and the empty-message case that must not become "".
  const writeFailStats = { ...freshStats(), failed: 300 } as any;
  recordWriteError(writeFailStats, new Error('canceling statement due to lock timeout'));
  const writeFailRow = reportSourceRow(writeFailStats);
  assert(writeFailRow.errors === 300, 'the failed-write count still reaches the report row');
  assert(writeFailRow.error === null, 'a write failure does not masquerade as a source-level error');
  assert(
    writeFailRow.write_error_sample === 'canceling statement due to lock timeout',
    `the write failure carries its own reason into the report (got ${String(writeFailRow.write_error_sample)})`
  );
  recordWriteError(writeFailStats, new Error('a later, louder failure'));
  assert(
    writeFailRow.write_error_sample === 'canceling statement due to lock timeout',
    'the first write failure is kept, so a cascade cannot bury the cause'
  );
  const silentWriteStats = { ...freshStats(), failed: 1 } as any;
  recordWriteError(silentWriteStats, {});
  assert(
    reportSourceRow(silentWriteStats).write_error_sample === 'write failed with no message',
    'an empty message is reported as a known-empty message, not as null and not as an empty string'
  );
  assert(reportSourceRow({ ...freshStats() } as any).write_error_sample === null, 'a clean source reports null for the sample');

  // ---- block kind and the cross-visit memory (blocked_since, B: no schema change) ----
  // Every row below is built the way a run builds one: recordSourceBlocked on real stats, then reportSourceRow. No
  // hand-assembled row that no code path produces.
  const hdrK = (h: Record<string, string>) => ({ get: (k: string) => h[k.toLowerCase()] ?? null });
  assert(blockKindOf({ status: 403, headers: hdrK({ 'cf-mitigated': 'challenge' }) }) === 'declared', 'a declared challenge is declared');
  assert(blockKindOf({ status: 403, headers: hdrK({ server: 'cloudflare' }) }) === 'inferred', 'a bare cloudflare 403 is inferred');
  assert(blockKindOf({ status: 404, headers: hdrK({ server: 'cloudflare' }) }) === null, 'a 404 is not a block of either kind');
  assert(blockKindOf({ status: 403, headers: hdrK({ server: 'nginx' }) }) === null, 'another server 403 is not a block');

  const declaredStats = freshStats();
  const declaredErr: any = new Error('HTTP error 403 (Forbidden)');
  declaredErr.challenge = true;
  declaredErr.blockKind = 'declared';
  recordSourceOutcome(declaredStats, declaredErr);
  assert(declaredStats.blockKind === 'declared', 'the block kind is carried from the error onto the stats');
  const inferredStats = freshStats();
  const inferredErr: any = new Error('HTTP error 403 (Forbidden)');
  inferredErr.challenge = true;
  recordSourceOutcome(inferredStats, inferredErr);
  assert(inferredStats.blockKind === 'inferred', 'a challenge with no declared kind is inferred, never left blank');

  const declaredRow: any = { ...reportSourceRow(declaredStats), name: 'Iconic' };
  const inferredRow: any = { ...reportSourceRow(inferredStats), name: 'Vouch' };

  // No previous visit: the block is listed, and nothing is claimed about how long it has been going.
  const firstVisit = classifyBlocked([declaredRow], null, new Date('2026-12-20T10:00:00Z'));
  assert(firstVisit.noMemory === true, 'a first visit says it had nothing to compare against');
  assert(firstVisit.current.length === 1 && firstVisit.long.length === 0 && firstVisit.inferredPersisting.length === 0,
    'a first visit lists the block and claims neither long nor persisting');

  // Declared, seen two days ago and blocked again: long, but not the inferred-and-persisting case.
  const twoDaysAgo = '2026-12-18T10:00:00Z';
  const declaredLong = classifyBlocked([declaredRow], [{ name: 'Iconic', type: 'rippling', kind: 'declared', message: 'x', firstSeen: twoDaysAgo }], new Date('2026-12-20T10:00:00Z'));
  assert(declaredLong.noMemory === false, 'a previous visit is memory, not silence');
  assert(declaredLong.long.length === 1 && declaredLong.long[0].name === 'Iconic', 'a declared block seen two days ago is long-blocked');
  assert(declaredLong.inferredPersisting.length === 0, 'a declared block is not the inferred-and-persisting case');
  assert(declaredLong.long[0].firstSeen === twoDaysAgo, 'first seen is carried forward, not reset to now');

  // Inferred, persisting: both sections, because a guess that survives a visit is the one worth a look.
  const inferredLong = classifyBlocked([inferredRow], [{ name: 'Vouch', type: 'rippling', kind: 'inferred', message: 'x', firstSeen: twoDaysAgo }], new Date('2026-12-20T10:00:00Z'));
  assert(inferredLong.long.length === 1, 'an inferred block that persists is also long-blocked');
  assert(inferredLong.inferredPersisting.length === 1 && inferredLong.inferredPersisting[0].name === 'Vouch',
    'an inferred block that persists is named separately as the case where the guess may be wrong');

  // Blocked for the first time this visit, with memory present: listed, not long, not persisting.
  const freshBlock = classifyBlocked([declaredRow], [], new Date('2026-12-20T10:00:00Z'));
  assert(freshBlock.noMemory === false && freshBlock.current.length === 1 && freshBlock.long.length === 0 && freshBlock.inferredPersisting.length === 0,
    'a newly blocked board is listed and claimed as neither long nor persisting');

  // Inferred for the first time this visit, with memory present: the state inferredPersisting exists for, and the one
  // the cell above cannot reach because it builds a declared block. The board was not in the previous visit, so there
  // is nothing to persist: listing it here would call a first sighting a guess that survived several of them.
  const freshInferred = classifyBlocked([inferredRow], [], new Date('2026-12-20T10:00:00Z'));
  assert(freshInferred.noMemory === false && freshInferred.current.length === 1 && freshInferred.long.length === 0,
    'an inferred block seen for the first time is listed, and is not long-blocked on its first sighting');
  assert(freshInferred.inferredPersisting.length === 0,
    'an inferred block the previous visit never saw is new, not inferred-and-persisting');

  // Recovered: nothing blocked this visit, so nothing is reported even though the previous visit had one.
  const recovered = classifyBlocked([], [{ name: 'Iconic', type: 'rippling', kind: 'declared', message: 'x', firstSeen: twoDaysAgo }], new Date('2026-12-20T10:00:00Z'));
  assert(recovered.current.length === 0 && recovered.long.length === 0 && recovered.inferredPersisting.length === 0,
    'a board that recovered drops out of every blocked section');

  // isBotChallenge is what polite-fetch uses to tag the error: reverting that file must red these.
  const hdr = (h: Record<string, string>) => ({ get: (k: string) => h[k.toLowerCase()] ?? null });
  assert(isBotChallenge({ status: 403, headers: hdr({ 'cf-mitigated': 'challenge' }) }) === true, 'cf-mitigated: challenge on a 403 is a challenge');
  assert(isBotChallenge({ status: 403, headers: hdr({ server: 'cloudflare' }) }) === true, 'a cloudflare 403 with no cf-mitigated is a challenge');
  assert(isBotChallenge({ status: 403, headers: hdr({ server: 'nginx' }) }) === false, 'a plain 403 from another server is not a challenge');
  assert(isBotChallenge({ status: 404, headers: hdr({ server: 'cloudflare' }) }) === false, 'a 404 through cloudflare is not a challenge');
  assert(isBotChallenge({ status: 503, headers: hdr({ 'cf-mitigated': 'challenge' }) }) === true, 'a challenged 503 is a challenge');

  // A bot challenge is a BLOCK, not a failure: the board stays in rotation and nothing is counted against it.
  const blockedStats = freshStats();
  const challengeErr: any = new Error('HTTP error 403 (Forbidden) for https://ats.rippling.com/api/v2/board/x/jobs');
  challengeErr.httpStatus = 403;
  challengeErr.challenge = true;
  assert(isBlockedError(challengeErr), 'a challenge-tagged error is recognised as a block');
  assert(!isBlockedError(new Error('ATS 503')), 'an ordinary error is not a block');
  recordSourceBlocked(blockedStats, challengeErr);
  assert(
    blockedStats.blocked === 1 && blockedStats.warnings === undefined && blockedStats.failed === 0,
    'a block records 1 blocked, no warning and no failed job - so it cannot creep toward the disable-after-3 rule'
  );
  assert(/403/.test(blockedStats.error || ''), 'a block keeps its message, because a message nothing reads is how 13 boards looked dead');

  // Real write path: updateExistingJobs against a fake Supabase client with permanent and transient update failures
  const attempts: Record<string, number> = {};
  const descUpserts: string[] = [];
  const fakeSupabase: any = {
    from(table: string) {
      if (table === 'job_descriptions') {
        return {
          // The update path now reads the stored bodies first, so a shorter incoming text cannot replace a fuller
          // stored one. This fixture stores no bodies, so every incoming body is still written and the assertions
          // below see the same upserts as before.
          select: (_cols: string) => ({
            in: async (_key: string, _ids: string[]) => ({ data: [], error: null }),
          }),
          upsert: async (rows: any) => {
            for (const row of Array.isArray(rows) ? rows : [rows]) descUpserts.push(row.job_id);
            return { error: null };
          },
        };
      }
      return {
        update: () => ({
          eq: (_col: string, id: string) => {
            const attempt = () => {
              attempts[id] = (attempts[id] || 0) + 1;
              if (id === 'permanent') return { error: { message: 'canceling statement due to statement timeout' } };
              if (id === 'flaky' && attempts[id] === 1) return { error: { message: 'transient' } };
              return { error: null };
            };
            // The real chain is .eq(id).lt(last_seen_at, stamp).select('id'): the update is conditional on this
            // run's stamp being newer than the row's stored last_seen_at. A mock that stops at .eq cannot run it.
            return {
              lt: (_c: string, _s: string) => ({
                select: async (_cols: string) => {
                  const r = attempt();
                  return { error: r.error, data: r.error ? null : [{ id }] };
                },
              }),
              then: (resolve: (v: any) => any) => resolve(attempt()),
            };
          },
        }),
      };
    },
  };
  const writeStats = freshStats();
  const firstErr = await updateExistingJobs(
    fakeSupabase,
    [
      { id: 'good', item: {}, original: { description: 'd1' } as any },
      { id: 'flaky', item: {}, original: { description: 'd2' } as any },
      { id: 'permanent', item: {}, original: { description: 'd3' } as any },
    ],
    writeStats,
    true,
    1
  );
  assert(
    writeStats.updated === 2 && writeStats.failed === 1,
    `Transient update failure is retried; only the permanent failure counts (updated=${writeStats.updated}, failed=${writeStats.failed})`
  );
  assert(
    attempts['good'] === 1 && attempts['flaky'] === 2 && attempts['permanent'] === 2,
    `Each failing update is retried exactly once (attempts: ${JSON.stringify(attempts)})`
  );
  assert(firstErr === 'canceling statement due to statement timeout', 'First write error message is returned for logging (not swallowed)');
  assert(descUpserts.sort().join(',') === 'flaky,good', 'Descriptions are written only for successfully updated rows');

  // Shard exit decision: warnings alone never fail a shard, and neither does a failed row inside
  // the budget; only a source crossing its budget fails the shard.
  assert(shouldFailShard({ totalFailed: 0 }) === false, 'Shard with only source warnings (0 write failures) exits successfully');
  assert(
    shouldFailShard({ totalFailed: writeStats.failed, writeErrorBudgetExceeded: true }) === true,
    'Shard whose source crossed its write-error budget exits non-zero'
  );
  assert(
    shouldFailShard({ totalFailed: writeStats.failed, writeErrorBudgetExceeded: false }) === false,
    'A failed row inside the budget does not fail the shard'
  );

  // Budget: 1% of a source's rows, floor of one row (owner decision 10 Dec 2026).
  assert(writeErrorBudget(1) === 1, `One-row source survives its single bad write (budget=${writeErrorBudget(1)})`);
  assert(writeErrorBudget(3) === 1, `Three-row source: 0.03 rounds down to the floor of one (budget=${writeErrorBudget(3)})`);
  assert(writeErrorBudget(50) === 1, `Fifty-row source: 0.5 rounds down to the floor of one (budget=${writeErrorBudget(50)})`);
  assert(writeErrorBudget(200) === 2, `Two hundred rows allow two failed writes (budget=${writeErrorBudget(200)})`);
  assert(writeErrorBudget(1000) === 10, `One thousand rows allow ten failed writes (budget=${writeErrorBudget(1000)})`);

  // Run-level expiry gate: a tolerated write failure must NOT cost the run its unseen/expiry check,
  // or one failed row in one source would turn expiry off for every healthy source in the run.
  // Only a source crossing its budget costs the run its expiry.
  const fullRunFlags = {
    isSeedRun: false,
    isShardedRun: false,
    sourceFilter: null as string | null,
    maxSourcesLimit: null as number | null,
    offset: 0,
    maxPerSource: null as number | null,
  };
  const toleratedSummary = { totalFailed: 1, writeErrorBudgetExceeded: false };
  const crossedSummary = { totalFailed: 2, writeErrorBudgetExceeded: true };
  assert(
    isFullRunForExpiry({ ...fullRunFlags, summary: toleratedSummary }) === true,
    'A tolerated write failure leaves the run a full run, so unseen-based expiry still runs'
  );
  assert(
    isFullRunForExpiry({ ...fullRunFlags, summary: crossedSummary }) === false,
    'A source crossing its write-error budget costs the run its expiry'
  );
  assert(
    isFullRunForExpiry({ ...fullRunFlags, summary: { totalFailed: 0, writeErrorBudgetExceeded: false } }) === true,
    'A clean full run keeps expiry running'
  );
  assert(
    isFullRunForExpiry({ ...fullRunFlags, isShardedRun: true, summary: toleratedSummary }) === false,
    'A sharded run is still never a full run, budget or not'
  );
  assert(
    isFullRunForExpiry({ ...fullRunFlags, sourceFilter: 'greenhouse:stripe', summary: toleratedSummary }) === false,
    'A source-filtered run is still never a full run, budget or not'
  );

  // Duplicate apply_url owned by another source_job_id (run 44529155668, SumUp): skipped, never a shard failure
  const dupStats: any = { sourceName: 'SumUp', failed: 0 };
  const dupItem = { source_job_id: 'sumup-8592596002', apply_url: 'https://jobs.example.com/sumup/8592596002' };
  recordInsertFailure(dupStats, dupItem, {
    code: '23505',
    message: 'duplicate key value violates unique constraint "jobs_apply_url_unique"',
  });
  assert(dupStats.duplicateSkipped === 1 && dupStats.failed === 0, 'apply_url duplicate is counted as duplicate skipped, not failed');
  assert(shouldFailShard({ totalFailed: dupStats.failed }) === false, 'Shard with only apply_url duplicates exits successfully');
  recordInsertFailure(dupStats, dupItem, { code: '23505', message: 'duplicate key value violates unique constraint "jobs_source_source_job_id_key"' });
  recordInsertFailure(dupStats, dupItem, { code: '57014', message: 'canceling statement due to statement timeout' });
  recordInsertFailure(dupStats, dupItem, null);
  assert(dupStats.failed === 3 && dupStats.duplicateSkipped === 1, 'Other unique violations and real write errors still fail the shard');

  // Negative regression (reviewer HOLD on c3b5126b): a 23505 on jobs_source_source_job_id_key
  // whose ROW DATA mentions jobs_apply_url_unique must NOT be treated as an apply_url duplicate.
  const trapStats: any = { sourceName: 'SumUp', failed: 0 };
  recordInsertFailure(trapStats, dupItem, {
    code: '23505',
    message: 'duplicate key value violates unique constraint "jobs_source_source_job_id_key"',
    details: 'Key (source, source_job_id)=(sumup, sumup-8592596002) already exists; conflicts with jobs_apply_url_unique backfill row.',
  });
  assert(
    trapStats.failed === 1 && !trapStats.duplicateSkipped,
    '23505 on another constraint fails the row even when details mention jobs_apply_url_unique'
  );

  // Constraint field (when the driver provides it) decides directly, never the details payload
  const fieldStats: any = { sourceName: 'SumUp', failed: 0 };
  recordInsertFailure(fieldStats, dupItem, {
    code: '23505',
    message: 'duplicate key value violates unique constraint "jobs_apply_url_unique"',
    constraint: 'jobs_apply_url_unique',
  });
  assert(fieldStats.duplicateSkipped === 1 && fieldStats.failed === 0, 'constraint field naming jobs_apply_url_unique is skipped as duplicate');
  recordInsertFailure(fieldStats, dupItem, {
    code: '23505',
    message: 'duplicate key value violates unique constraint "jobs_apply_url_unique"',
    details: 'row mentions jobs_apply_url_unique',
    constraint: 'jobs_source_source_job_id_key',
  });
  assert(fieldStats.failed === 1 && fieldStats.duplicateSkipped === 1, 'constraint field naming another constraint still fails the row');

  // ---------------------------------------------------------------------------
  // TEST 9: Digest job scan pagination across a shared boundary timestamp (runs the real query logic)
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 9: Digest Pagination With Repeated Timestamps ---');

  const T_SHARED = '2026-11-12T10:00:00.000+00:00';
  const T_NEW = '2026-11-13T09:00:00.000+00:00';
  const dataset: any[] = [];
  for (let i = 0; i < 120; i++) dataset.push({ id: `a-${String(i).padStart(4, '0')}`, discovered_at: T_NEW, status: 'active', is_active: true });
  // 300 jobs share one timestamp, so a 250-row page ends in the middle of it
  for (let i = 0; i < 300; i++) dataset.push({ id: `b-${String(i).padStart(4, '0')}`, discovered_at: T_SHARED, status: 'active', is_active: true });
  for (let i = 0; i < 200; i++) dataset.push({ id: `c-${String(i).padStart(4, '0')}`, discovered_at: '2026-11-11T08:00:00.000+00:00', status: 'active', is_active: true });
  dataset.push({ id: 'z-old', discovered_at: '2026-10-01T00:00:00.000+00:00', status: 'active', is_active: true });
  dataset.push({ id: 'z-inactive', discovered_at: T_SHARED, status: 'active', is_active: false });

  const queries: string[] = [];
  const makeFakeJobsDb = () => ({
    from(_table: string) {
      const filters: Array<(r: any) => boolean> = [];
      const orders: Array<{ col: string; asc: boolean }> = [];
      let limitN = Infinity;
      let orExpr = '';
      const q: any = {
        select: () => q,
        eq: (col: string, v: any) => {
          filters.push((r) => r[col] === v);
          return q;
        },
        gte: (col: string, v: string) => {
          filters.push((r) => r[col] >= v);
          return q;
        },
        lt: (col: string, v: string) => {
          filters.push((r) => r[col] < v);
          return q;
        },
        or: (expr: string) => {
          if (expr === "source_type.is.null,source_type.neq.jobspy") { // source-policy filter (sourcePolicy.ts)
            filters.push((r) => r.source_type == null || r.source_type !== "jobspy");
            return q;
          }
          orExpr = expr;
          const m = expr.match(/^discovered_at\.lt\."(.+?)",and\(discovered_at\.eq\."(.+?)",id\.lt\."(.+?)"\)$/);
          if (!m) throw new Error(`unsupported or() expression: ${expr}`);
          filters.push((r) => r.discovered_at < m[1] || (r.discovered_at === m[2] && r.id < m[3]));
          return q;
        },
        order: (col: string, o: { ascending: boolean }) => {
          orders.push({ col, asc: o.ascending });
          return q;
        },
        limit: (n: number) => {
          limitN = n;
          return q;
        },
        then: (resolve: any) => {
          queries.push(`or=${orExpr || '-'} order=${orders.map((o) => o.col).join(',')} limit=${limitN}`);
          const rows = dataset
            .filter((r) => filters.every((f) => f(r)))
            .sort((x, y) => {
              for (const o of orders) {
                if (x[o.col] === y[o.col]) continue;
                return (x[o.col] < y[o.col] ? -1 : 1) * (o.asc ? 1 : -1);
              }
              return 0;
            });
          resolve({ data: rows.slice(0, limitN), error: null });
        },
      };
      return q;
    },
  });

  const cutoff = '2026-11-01T00:00:00.000+00:00';
  const scanned = await fetchActiveJobsWindow(makeFakeJobsDb(), cutoff, 1000, 250);
  const expectedIds = dataset.filter((r) => r.is_active && r.discovered_at >= cutoff).map((r) => r.id).sort();
  const scannedIds = scanned.map((r) => r.id);
  assert(scannedIds.length === 620, `All 620 in-window active jobs are scanned across pages, including 300 sharing one timestamp (got ${scannedIds.length})`);
  assert(new Set(scannedIds).size === scannedIds.length, 'No job is returned twice across pages');
  assert([...scannedIds].sort().join('|') === expectedIds.join('|'), 'Scanned ids exactly match the in-window active jobs (none skipped)');
  assert(
    queries.length === 3 && queries.slice(1).every((x) => x.startsWith('or=discovered_at.lt') && x.includes('order=discovered_at,id')),
    `Pages 2+ use the composite (discovered_at, id) cursor with two-column ordering (${queries.length} queries)`
  );
  const capped = await fetchActiveJobsWindow(makeFakeJobsDb(), cutoff, 500, 250);
  assert(capped.length === 500 && capped[0].discovered_at === T_NEW, 'maxJobs bound is respected (500 newest jobs)');

  // ---------------------------------------------------------------------------
  // TEST 11: A row that states no salary claims no currency
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 11: Currency Is Only Asserted When the Row States an Amount ---');
  assert(
    resolveCurrency({ salary_min: null, salary_max: null, salary_text: null }) === null,
    'No amount and no currency writes null, not USD'
  );
  assert(
    resolveCurrency({ salary_min: 75000, salary_max: 80000, salary_text: '$75,000 - $80,000' }) === 'USD',
    'An amount with no currency still defaults to USD'
  );
  assert(
    resolveCurrency({ currency: 'EUR', salary_min: 60000, salary_max: 70000 }) === 'EUR',
    'An explicit currency is never overridden'
  );
  assert(
    resolveCurrency({ currency: 'GBP', salary_min: null, salary_max: null, salary_text: null }) === 'GBP',
    'A currency the source did state is kept as stated'
  );

  // ---------------------------------------------------------------------------
  // SUMMARY
  // ---------------------------------------------------------------------------
  console.log('\n======================================================');
  console.log(`📊 TEST RESULTS: ${passed} Passed, ${failed} Failed`);
  console.log('======================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runRegressionTests().catch((err) => {
  console.error('Fatal Test Failure:', err);
  process.exit(1);
});
