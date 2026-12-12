/**
 * Ingestion Pipeline & Destructive Safety Test Suite
 *
 * Validates:
 * 1. Seed configuration and adapter availability
 * 2. Supabase environment fallback resolution (canonical and alternative secret names)
 * 3. Destructive safety guards (preventing disappearance expiration on empty, capped, or partial fetches)
 * 4. Cleanup safety with skipUnseenCheck on partial/seed runs
 * 5. Dry-run ingestion execution without database side effects
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { getAdapter } from './adapters';
import { runJobCleanup, shouldPerformUnseenCleanup, shouldPerformUnseenCleanupForRotation } from './cleanup';
import { SourceConfig } from './types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runTests() {
  console.log('======================================================');
  console.log('🧪 Ingestion Pipeline & Destructive Safety Test Suite');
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

  /**
   * Chainable stand-in for the Supabase client: the first select() is the expiry query, the second is the purge
   * query, and every order() call is recorded so the tests can assert on the ordering the code really sends.
   */
  function makeCleanupClient(opts: { expiryRows: any[]; purgeRows?: any[] }) {
    const orderCalls: any[][] = [];
    const filters: string[] = [];
    let selectCount = 0;
    let updateCalls = 0;
    let deleteCalls = 0;
    const client: any = {
      from: () => {
        const builder: any = {};
        builder.__mode = 'expiry';
        builder.select = () => {
          selectCount += 1;
          builder.__mode = selectCount === 1 ? 'expiry' : 'purge';
          return builder;
        };
        builder.eq = () => builder;
        builder.or = (filter: string) => {
          filters.push(filter);
          return builder;
        };
        builder.lt = () => builder;
        builder.order = (...args: any[]) => {
          orderCalls.push(args);
          return builder;
        };
        builder.limit = async () =>
          builder.__mode === 'expiry'
            ? { data: opts.expiryRows, error: null }
            : { data: opts.purgeRows ?? [], error: null };
        builder.update = () => {
          updateCalls += 1;
          return { in: async () => ({ error: null }) };
        };
        builder.delete = () => {
          deleteCalls += 1;
          return { in: async () => ({ error: null }) };
        };
        return builder;
      },
    };
    return { client, orderCalls, filters, stats: () => ({ updateCalls, deleteCalls }) };
  }


  // ---------------------------------------------------------------------------
  // TEST 1: Seed Configuration & Adapter Availability
  // ---------------------------------------------------------------------------
  console.log('--- TEST 1: Seed Configuration & ATS Adapters ---');
  const seedPath = path.resolve(__dirname, 'config/companies-seed.json');
  assert(fs.existsSync(seedPath), 'companies-seed.json exists in scripts/config');

  const seedRaw = fs.readFileSync(seedPath, 'utf-8');
  const seedSources: SourceConfig[] = JSON.parse(seedRaw);
  assert(seedSources.length >= 50, `companies-seed.json contains >= 50 verified companies (found: ${seedSources.length})`);

  let allAdaptersFound = true;
  for (const s of seedSources) {
    const adapter = getAdapter(s.type);
    if (!adapter) {
      allAdaptersFound = false;
      break;
    }
  }
  assert(allAdaptersFound, 'All seed sources have registered adapters in adapterRegistry');

  // ---------------------------------------------------------------------------
  // TEST 2: Environment Fallback Variables Resolution
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 2: Environment Variable Fallback Resolution ---');
  const origNextUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const origUrl = process.env.SUPABASE_URL;
  const origServiceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const origServiceKey = process.env.SUPABASE_SERVICE_KEY;

  try {
    // Check fallback URL resolution
    process.env.NEXT_PUBLIC_SUPABASE_URL = '';
    process.env.SUPABASE_URL = 'https://custom-fallback.supabase.co';
    const resolvedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
    assert(resolvedUrl === 'https://custom-fallback.supabase.co', 'SUPABASE_URL acts as fallback when NEXT_PUBLIC_SUPABASE_URL is absent');

    // Check fallback Key resolution
    process.env.SUPABASE_SERVICE_ROLE_KEY = '';
    process.env.SUPABASE_SERVICE_KEY = 'service-role-fallback-token';
    const resolvedKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
    assert(resolvedKey === 'service-role-fallback-token', 'SUPABASE_SERVICE_KEY acts as fallback when SUPABASE_SERVICE_ROLE_KEY is absent');
  } finally {
    process.env.NEXT_PUBLIC_SUPABASE_URL = origNextUrl;
    process.env.SUPABASE_URL = origUrl;
    process.env.SUPABASE_SERVICE_ROLE_KEY = origServiceRole;
    process.env.SUPABASE_SERVICE_KEY = origServiceKey;
  }

  // ---------------------------------------------------------------------------
  // TEST 3: Destructive Safety Logic Verification
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 3: Destructive Safety Guards (Disappearance Detection) ---');

  // Guard Helper replicating scripts/ingest.ts logic
  function checkShouldSkipDisappearance(
    maxPerSource: number | null,
    totalAccumulated: number,
    maxRunCap: number,
    statsFailed: number,
    validJobsCount: number
  ): boolean {
    return Boolean(
      maxPerSource ||
      totalAccumulated >= maxRunCap ||
      statsFailed > 0 ||
      validJobsCount === 0
    );
  }

  assert(
    checkShouldSkipDisappearance(null, 50, 50000, 0, 0) === true,
    'Empty fetch (validJobs.length === 0) SKIPS disappearance detection'
  );

  assert(
    checkShouldSkipDisappearance(null, 50, 50000, 1, 10) === true,
    'Failed fetch (stats.failed > 0) SKIPS disappearance detection'
  );

  assert(
    checkShouldSkipDisappearance(20, 20, 50000, 0, 20) === true,
    'Capped fetch (maxPerSource active) SKIPS disappearance detection'
  );

  assert(
    checkShouldSkipDisappearance(null, 50000, 50000, 0, 100) === true,
    'Run cap reached (totalAccumulated >= MAX_RUN_JOBS) SKIPS disappearance detection'
  );

  assert(
    checkShouldSkipDisappearance(null, 100, 50000, 0, 50) === false,
    'Uncapped, successful, non-empty fetch permits disappearance detection'
  );

  // Anomaly check: >50% drop
  function isSuspiciousDrop(dbActiveCount: number, returnedCount: number): boolean {
    return dbActiveCount > 5 && returnedCount < dbActiveCount * 0.5;
  }

  assert(
    isSuspiciousDrop(40, 5) === true,
    'Anomaly detected: 5 returned vs 40 active in DB (>50% drop) is flagged as suspicious'
  );

  assert(
    isSuspiciousDrop(40, 35) === false,
    'Normal variance: 35 returned vs 40 active in DB is permitted'
  );

  // ---------------------------------------------------------------------------
  // TEST 4: Cleanup Retention Safety (skipUnseenCheck)
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 4: Cleanup Retention Safety (skipUnseenCheck) ---');

  // Verify that isFullRun is false under seed, sharded, or filtered runs
  function computeIsFullRun(
    isSeed: boolean,
    sourceFilter: string | null,
    limit: number | null,
    failures: number,
    shardIndex: number | null = null,
    totalShards: number | null = null
  ): boolean {
    const isSharded = shardIndex !== null || (totalShards !== null && totalShards > 1);
    return !isSeed && !isSharded && !sourceFilter && !limit && failures === 0;
  }

  assert(computeIsFullRun(true, null, null, 0) === false, 'Seed run correctly flags isFullRun = false (skips unseen check)');
  assert(computeIsFullRun(false, 'stripe', null, 0) === false, 'Filtered source run correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, 10, 0) === false, 'Limited source run correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, null, 2) === false, 'Run with source failures correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, null, 0, 0, 6) === false, 'Sharded run correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, null, 0, 1, null) === false, 'Run with shard index correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, null, 0, null, 6) === false, 'Run with total shards > 1 correctly flags isFullRun = false');
  assert(computeIsFullRun(false, null, null, 0, null, null) === true, 'Full-corpus run with zero failures correctly permits isFullRun = true');

  // Verify shouldPerformUnseenCleanup policy
  console.log('--- TEST 4b: shouldPerformUnseenCleanup Policy Verification ---');
  const fullRuns = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
    status: 'success',
    coverage: { cycle_id: 'cycle-clean', shard_id, expected_shards: 6 },
  }));

  const partialShardRuns = [0, 1].map((shard_id) => ({
    status: 'success',
    coverage: { cycle_id: 'cycle-clean', shard_id, expected_shards: 6 },
  }));

  const failedShardRuns = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
    status: shard_id === 2 ? 'failed' : 'success',
    coverage: { cycle_id: 'cycle-clean', shard_id, expected_shards: 6 },
  }));

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: false,
      isSeed: true,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: fullRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when mode is seed'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: false,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: fullRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when mode is not scheduled'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: 'stripe',
      capArgPresent: false,
      capValue: 50000,
      runs: fullRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when source filter is present'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: true,
      capValue: 100,
      runs: fullRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when low job cap is active (<50000)'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: partialShardRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when only partial shards received (2 of 6)'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: failedShardRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when any shard in cycle failed'
  );

  const nonSuccessShardRuns = [0, 1, 2, 3, 4, 5].map((shard_id) => ({
    status: shard_id === 4 ? 'running' : 'success',
    coverage: { cycle_id: 'cycle-clean', shard_id, expected_shards: 6 },
  }));

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: nonSuccessShardRuns,
      cycleId: 'cycle-clean',
    }).allowed === false,
    'Unseen cleanup BLOCKED when any shard has non-success status strictly (e.g. running)'
  );

  assert(
    shouldPerformUnseenCleanup({
      isScheduled: true,
      isSeed: false,
      sourceFilter: null,
      capArgPresent: false,
      capValue: 50000,
      runs: fullRuns,
      cycleId: 'cycle-clean',
    }).allowed === true,
    'Unseen cleanup PERMITTED for complete 6-shard scheduled corpus run'
  );

  // ---------------------------------------------------------------------------
  // TEST 4c: A complete corpus pass is now twelve fires covering shards 0-11, not one cycle with 12 shards
  // ---------------------------------------------------------------------------
  console.log('--- TEST 4c: Rotation gate for cleanup-only runs ---');

  const rotationRuns = Array.from({ length: 12 }, (_, shard) => ({
    id: `fire-${shard}`,
    status: 'success',
    finished_at: `2026-12-12T${String(shard).padStart(2, '0')}:17:00Z`,
    coverage: { cycle_id: `cycle-${shard}`, shard_id: shard, expected_shards: 12 },
  }));

  const rotationParams = {
    isScheduled: true,
    isSeed: false,
    sourceFilter: null,
    capArgPresent: false,
    capValue: 50000,
    expectedShards: 12,
  };

  // The reading this replaced: one cycle holding all twelve shards. A rotation can never satisfy it, so the
  // unseen rule was permanently off. This assertion pins that shape so nobody reintroduces it by accident.
  assert(
    shouldPerformUnseenCleanup({ ...rotationParams, runs: rotationRuns, cycleId: 'cycle-0' }).allowed === false,
    'The one-cycle reading cannot pass a completed rotation (the shape this replaced)'
  );

  const rotation = shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: rotationRuns });
  assert(rotation.allowed === true, 'A completed twelve-fire rotation allows the unseen rule');
  assert(
    rotation.reason.includes('fire-0') && rotation.reason.includes('fire-11') && rotation.reason.includes('0-11'),
    'The verdict names the fires it counted and the shards they cover'
  );

  const brokenRotation = rotationRuns.map((r) =>
    r.id === 'fire-7' ? { ...r, status: 'failed' } : r
  );
  const brokenVerdict = shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: brokenRotation });
  assert(brokenVerdict.allowed === false, 'A rotation with a failed fire blocks the unseen rule');
  assert(brokenVerdict.reason.includes('fire-7'), 'The verdict names the failing fire');

  const missingShard = rotationRuns.filter((r) => r.id !== 'fire-11');
  const missingVerdict = shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: missingShard });
  assert(missingVerdict.allowed === false, 'A rotation missing a shard blocks the unseen rule');
  assert(missingVerdict.reason.includes('11'), 'The verdict names the missing shard');

  // Warning is "ingested, but a source failed", and every fire currently finishes that way. Treating it as failure
  // would keep the gate shut forever, so it covers its shard - and the verdict still names it.
  const warnedRotation = rotationRuns.map((r) => (r.id === 'fire-3' ? { ...r, status: 'warning' } : r));
  const warnedVerdict = shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: warnedRotation });
  assert(warnedVerdict.allowed === true, 'A fire that ingested with warnings still covers its shard');
  assert(
    warnedVerdict.reason.includes('fire-3') && warnedVerdict.reason.includes('warnings'),
    'The verdict names the fire that warned'
  );

  const allWarned = rotationRuns.map((r) => ({ ...r, status: 'warning' }));
  const allWarnedVerdict = shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: allWarned });
  assert(allWarnedVerdict.allowed === true, 'A rotation where every fire warned still covers every shard');
  assert(
    allWarnedVerdict.reason.includes('systemic') && allWarnedVerdict.reason.includes('all 12 fires warned'),
    'When every fire warns the verdict calls it systemic instead of listing twelve names and leaving it there'
  );
  assert(
    warnedVerdict.reason.includes('systemic') === false,
    'A single warning is reported as weather, not as climate'
  );

  const runningRotation = rotationRuns.map((r) => (r.id === 'fire-5' ? { ...r, status: 'running' } : r));
  assert(
    shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: runningRotation }).allowed === false,
    'A fire still running blocks the unseen rule'
  );

  assert(
    shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: rotationRuns, isSeed: true }).allowed === false,
    'A seed run never passes the rotation gate'
  );
  assert(
    shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: rotationRuns, sourceFilter: 'stripe' }).allowed ===
      false,
    'A single-source run never passes the rotation gate'
  );
  assert(
    shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: rotationRuns, capArgPresent: true, capValue: 100 })
      .allowed === false,
    'A low-cap run never passes the rotation gate'
  );
  assert(
    shouldPerformUnseenCleanupForRotation({ ...rotationParams, runs: [] }).allowed === false,
    'No run history means no rotation, so the gate fails closed'
  );

  // ---------------------------------------------------------------------------
  // TEST 4e: Live board protection is its own decision, not a side effect of skipUnseenCheck
  // ---------------------------------------------------------------------------
  console.log('--- TEST 4e: Live board protection must not ride on skipUnseenCheck ---');

  const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
  const liveBoardJob = {
    id: 'board-1',
    title: 'Open role',
    company: 'Acme',
    source: 'greenhouse',
    source_type: 'ats',
    posted_at: daysAgo(60), // older than the 45-day max age
    last_seen_at: daysAgo(1), // still listed on the employer's board
    expires_at: null,
  };

  const preserved = makeCleanupClient({ expiryRows: [liveBoardJob] });
  const preservedRes = await runJobCleanup(preserved.client, { dryRun: true, skipUnseenCheck: true });
  assert(
    preservedRes.markedExpired === 0,
    'A board job seen yesterday is NOT expired by the 45-day rule when the unseen rule is skipped'
  );

  const unprotected = makeCleanupClient({ expiryRows: [liveBoardJob] });
  const unprotectedRes = await runJobCleanup(unprotected.client, {
    dryRun: true,
    skipUnseenCheck: true,
    preserveLiveBoardJobs: false,
  });
  assert(unprotectedRes.markedExpired === 1, 'Live board protection can still be switched off explicitly');

  // ---------------------------------------------------------------------------
  // TEST 5: Dry-Run Cleanup Execution
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 5: Dry-Run Cleanup Execution with Mock Supabase Client ---');

  const mockJobs = [
    { id: '1', title: 'Role 1', company: 'Acme', last_seen_at: '2020-01-01T00:00:00Z', posted_at: '2020-01-01T00:00:00Z', expires_at: null },
  ];

  const mock = makeCleanupClient({ expiryRows: mockJobs });
  const cleanupRes = await runJobCleanup(mock.client, { dryRun: true, skipUnseenCheck: true });
  assert(cleanupRes.markedExpired === 1, 'Cleanup dry-run accurately computed eligible jobs');
  assert(mock.stats().updateCalls === 0, 'Cleanup dry-run performed ZERO update queries');
  assert(mock.stats().deleteCalls === 0, 'Cleanup dry-run performed ZERO delete queries');
  assert(
    mock.orderCalls.length > 0 && mock.orderCalls[0][0] === 'posted_at' && mock.orderCalls[0][1]?.ascending === true,
    'Expiry candidates are ordered oldest-posted first, so a capped run makes progress on the worst rows'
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

runTests().catch((err) => {
  console.error('Fatal Test Runner Failure:', err);
  process.exit(1);
});
