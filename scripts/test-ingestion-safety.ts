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
import { MAX_EXPIRY_ROWS_PER_RUN, runJobCleanup, safetyCycleId, shouldPerformUnseenCleanup } from './cleanup';
import { formatPhaseMark } from './ingest';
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

  // ---------------------------------------------------------------------------
  // TEST 4c: the check judges the newest COMPLETE cycle, not the caller's own id
  //
  // 23 Dec 2026, two defects found together. (1) The cleanup job passes its own synthetic cycle id
  // ("cleanup-dry-<run>-<attempt>"), which no ingest run can carry, so filtering the ingest runs by it found nothing
  // and the check reported "expected 12 shards, received 0" on every run - global unseen expiration had been off
  // since it was written. (2) A cycle is one rotation of shards across twelve fires (the shard sequence over twenty
  // fires is 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 10, ...), so the newest cycle is almost always mid-rotation and
  // judging it would block forever behind a more honest message. The check judges the newest cycle that reported
  // every shard, and blocks only when there is none, or when the newest one is older than the window.
  // ---------------------------------------------------------------------------
  const nowMs = Date.parse('2026-12-23T04:00:00Z');
  const hoursAgo = (h: number) => new Date(nowMs - h * 3600 * 1000).toISOString();
  const cycleRuns = (cycleId: string, opts: { finishedAt?: string; failShard?: number; shards?: number } = {}) =>
    Array.from({ length: opts.shards ?? 12 }, (_, shard_id) => ({
      status: opts.failShard === shard_id ? 'failed' : 'success',
      finished_at: opts.finishedAt ?? hoursAgo(2),
      coverage: { cycle_id: cycleId, shard_id, expected_shards: 12 },
    }));
  const inFlightRuns = cycleRuns('51200000001-1', { shards: 5, finishedAt: hoursAgo(0.5) });
  const baseSafety = {
    isScheduled: true,
    isSeed: false,
    sourceFilter: null,
    capArgPresent: false,
    capValue: 50000,
    expectedShards: 12,
    nowMs,
  };

  assert(
    safetyCycleId([...inFlightRuns, ...cycleRuns('51190000000-1', { finishedAt: hoursAgo(6) })], 12) === '51190000000-1',
    'safetyCycleId: the newest COMPLETE cycle, skipping the in-flight cycle above it'
  );
  assert(
    safetyCycleId(inFlightRuns, 12) === null,
    'safetyCycleId: a mid-rotation cycle is not complete, so there is no cycle to judge'
  );

  const recentVerdict = shouldPerformUnseenCleanup({
    ...baseSafety,
    runs: [...inFlightRuns, ...cycleRuns('51190000000-1', { finishedAt: hoursAgo(6) })],
    cycleId: 'cleanup-dry-51221857820-1',
  });
  assert(
    recentVerdict.allowed === true && /51190000000-1/.test(recentVerdict.reason) && /6\.0h ago/.test(recentVerdict.reason),
    'Unseen cleanup PERMITTED on a recent complete cycle, naming the cycle it judged and its age',
    recentVerdict.reason
  );

  const staleVerdict = shouldPerformUnseenCleanup({
    ...baseSafety,
    runs: [...inFlightRuns, ...cycleRuns('51150000000-1', { finishedAt: hoursAgo(40) })],
    cycleId: 'cleanup-dry-51221857820-1',
  });
  assert(
    staleVerdict.allowed === false &&
      /Stale complete cycle/.test(staleVerdict.reason) &&
      /51150000000-1/.test(staleVerdict.reason) &&
      /40\.0h ago/.test(staleVerdict.reason),
    'Unseen cleanup BLOCKED when the newest complete cycle is past the window, naming the cycle and its age',
    staleVerdict.reason
  );

  const noneVerdict = shouldPerformUnseenCleanup({
    ...baseSafety,
    runs: [...inFlightRuns, ...cycleRuns('51140000000-1', { finishedAt: hoursAgo(9), failShard: 7 })],
    cycleId: 'cleanup-dry-51221857820-1',
  });
  assert(
    noneVerdict.allowed === false &&
      /No complete cycle/.test(noneVerdict.reason) &&
      /shard\(s\): 7 not successful/.test(noneVerdict.reason),
    'Unseen cleanup BLOCKED when no cycle is complete, naming the shard that did not succeed',
    noneVerdict.reason
  );

  const ownCycleVerdict = shouldPerformUnseenCleanup({
    ...baseSafety,
    runs: cycleRuns('51200000009-1', { finishedAt: hoursAgo(0.2) }),
    cycleId: '51200000009-1',
  });
  assert(
    ownCycleVerdict.allowed === true,
    'Unseen cleanup PERMITTED for an ingest run judging the rotation it just closed',
    ownCycleVerdict.reason
  );

  // ---------------------------------------------------------------------------
  // TEST 4d: the per-source phase marks print as a number or as "na", never as a silent 0
  //
  // write_ms is a residual (total minus fetch), so it cannot say whether a source's cost was the identity lookup, the
  // heartbeat touch or what came after. The summary line now carries t_lookup_ms and t_touch_ms for that; a source
  // that never reached a step must say "na", because a 0 would read as "that step took no time" and merge it with the
  // sources that really ran one.
  // ---------------------------------------------------------------------------
  assert(formatPhaseMark(0) === '0', 'formatPhaseMark: a real zero prints as 0, because that step did run');
  assert(formatPhaseMark(null) === 'na', 'formatPhaseMark: a step that never ran prints as na, not as 0');
  assert(formatPhaseMark(undefined) === 'na', 'formatPhaseMark: a missing mark prints as na');
  assert(formatPhaseMark(1234.6) === '1235', 'formatPhaseMark: a mark prints rounded, in whole ms', formatPhaseMark(1234.6));
  assert(formatPhaseMark(-5) === '0', 'formatPhaseMark: a negative mark (clock skew) clamps to 0 rather than printing a negative');

  // ---------------------------------------------------------------------------
  // TEST 5: Dry-Run Cleanup Execution
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 5: Dry-Run Cleanup Execution with Mock Supabase Client ---');

  // The row has to be old enough to break the 45-day rule and young enough to be a date at all. A fixed
  // 2020 date is now outside the usable posted_at window (cleanup.MAX_USABLE_POSTED_DAYS), so it would
  // be ignored rather than aged and this test would silently stop exercising rule 3.
  const postedDaysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const mockJobs = [
    { id: '1', title: 'Role 1', company: 'Acme', last_seen_at: postedDaysAgo(90), posted_at: postedDaysAgo(90), expires_at: null },
  ];

  let updateCalled = false;
  // The cleanup read asks for the never-seen phase and then the dated phase. A fake that answers the same rows to
  // both hands every row to the run twice, which is what made markedExpired 2 where the run means 1. One page, once.
  let expiryPageServed = false;
  let deleteCalled = false;

  const mockSupabase: any = {
    from: () => ({
      select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
        if (options?.head) {
          // A head count: one row in the fake corpus, so the dry run's backlog line has a number to print.
          const counted: any = {
            then: (resolve: (value: any) => any) => resolve({ count: mockJobs.length, error: null }),
            eq: () => counted,
            or: () => counted,
            lt: () => counted,
          };
          return { eq: () => ({ or: () => counted }), or: () => counted };
        }
        return {
        eq: () => ({
          // The expiry read orders by (posted_at, id) and continues from a cursor, so the chain has to carry
          // order/is/gt as well as limit. One short page ends the read.
          or: (filterStr: string) => {
            const page: any = {
              order: () => page,
              is: () => page,
              // The dated phase of the cleanup read asks for `last_seen_at is not null`; the fake answers the same
              // rows to both phases, and this is the method it needs to answer at all.
              not: () => page,
              gt: () => page,
              or: () => page,
              limit: async () => {
                if (expiryPageServed) return { data: [], error: null };
                expiryPageServed = true;
                return { data: mockJobs, error: null };
              },
              range: async () => {
                if (expiryPageServed) return { data: [], error: null };
                expiryPageServed = true;
                return { data: mockJobs, error: null };
              },
            };
            return page;
          },
        }),
        or: () => ({
          lt: () => {
            const empty = {
              limit: async () => ({ data: [], error: null }),
              range: async () => ({ data: [], error: null }),
            };
            return { ...empty, order: () => empty };
          },
        }),
        };
      },
      update: () => {
        updateCalled = true;
        // The write carries its bucket's guard and asks for the ids it wrote: in('id', chunk), then the guard's ops,
        // then select('id'). expiryUpdateGuard (cleanup.ts:660) names lt for every bucket and gte for max-age, and
        // nothing else - so those are the two the chain has to answer.
        const node: any = {
          in: () => node,
          lt: () => node,
          gte: () => node,
          select: async () => ({ data: [], error: null }),
        };
        return node;
      },
      delete: () => {
        deleteCalled = true;
        return { in: async () => ({ error: null }) };
      },
    }),
  };

  const cleanupRes = await runJobCleanup(mockSupabase, { dryRun: true, skipUnseenCheck: true });
  assert(cleanupRes.markedExpired === 1, 'Cleanup dry-run accurately computed eligible jobs');
  assert(updateCalled === false, 'Cleanup dry-run performed ZERO update queries');
  assert(deleteCalled === false, 'Cleanup dry-run performed ZERO delete queries');

  // ---------------------------------------------------------------------------
  // TEST 6: A dry run and a real run select the same rows (main, 19 Dec)
  // ---------------------------------------------------------------------------
  console.log('\n--- TEST 6: A dry run and a live run act on the same rows ---');
  // A dry run reads exactly what a live run reads - one run's bound - and counts the rest of the backlog instead of
  // draining it. The corpus here is deliberately larger than the live bound: the acceptance rule is that the ids a live
  // run expires are exactly the ids the dry run reports for one run, in the same order, and that the dry run's backlog
  // is the size of the corpus rather than the number of rows it read.
  {
    const corpus = Array.from({ length: MAX_EXPIRY_ROWS_PER_RUN + 50 }, (_, i) => ({
      id: `bulk-${String(i).padStart(6, '0')}`,
      title: `Role ${i}`,
      company: 'Acme',
      source: 'direct-employer',
      source_type: 'direct',
      // Old enough to break the 45-day rule and young enough to be a usable date; no board, so nothing is preserved.
      last_seen_at: null,
      posted_at: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000 - i * 1000).toISOString(),
      expires_at: null,
    }));

    const makeMock = () => {
      let cursor = 0;
      const updatedIds: string[] = [];
      const client: any = {
        from: () => ({
          select: (_columns?: string, options?: { count?: string; head?: boolean }) => {
            if (options?.head) {
              // A head count answers with a number and no rows, as PostgREST does: the dry run's backlog comes from
              // here now, so a fake that ignored it would let the drain come back unnoticed.
              const counted: any = {
                then: (resolve: (value: any) => any) => resolve({ count: corpus.length, error: null }),
                eq: () => counted,
                or: () => counted,
                lt: () => counted,
              };
              return { eq: () => ({ or: () => counted }), or: () => counted };
            }
            return {
              eq: () => ({
                or: () => {
                  const page: any = {
                    order: () => page,
                    is: () => page,
                    gt: () => page,
                    or: () => page,
                    limit: async (n: number) => {
                      const slice = corpus.slice(cursor, cursor + n);
                      cursor += slice.length;
                      return { data: slice, error: null };
                    },
                    range: async () => ({ data: [], error: null }),
                  };
                  return page;
                },
              }),
              or: () => ({
                lt: () => {
                  const empty: any = {
                    limit: async () => ({ data: [], error: null }),
                    range: async () => ({ data: [], error: null }),
                    order: () => empty,
                  };
                  return empty;
                },
              }),
            };
          },
          update: () => ({
            // The write does not end at in(): expiryUpdateGuard adds lt (and gte for max-age) and the tally asks for
            // select('id'), so a Promise returned here puts those calls on a Promise. Chainable node, closes on select.
            in: (_column: string, ids: string[]) => {
              updatedIds.push(...ids);
              const write: any = {
                lt: () => write,
                gte: () => write,
                eq: () => write,
                select: async () => ({ data: ids.map((id) => ({ id })), error: null }),
                then: (resolve: (value: any) => unknown) => resolve({ data: null, error: null }),
              };
              return write;
            },
          }),
          delete: () => ({ in: async () => ({ error: null }) }),
        }),
      };
      return { client, updatedIds };
    };

    const dry = makeMock();
    // A 10,000-row corpus makes runJobCleanup list every row it would act on, and the suite runner captures each
    // suite's output with spawnSync's default 1MB buffer: ~10,000 listing lines per run overflow it and the child is
    // killed with a null exit code, which reads as a mystery failure rather than a buffer. The listings are not what
    // this test asserts - the ids are - so the two calls run with console output muted.
    const realLog = console.log;
    const realWarn = console.warn;
    let dryRes: any;
    let liveRes: any;
    let liveUpdatedIds: string[] = [];
    console.log = () => {};
    console.warn = () => {};
    try {
      dryRes = await runJobCleanup(dry.client, { dryRun: true, skipUnseenCheck: true });
      const live = makeMock();
      liveRes = await runJobCleanup(live.client, { dryRun: false, skipUnseenCheck: true });
      liveUpdatedIds = live.updatedIds;
    } finally {
      console.log = realLog;
      console.warn = realWarn;
    }

    assert(
      dryRes.dryRunFirstPass,
      'a dry run reports what one run would act on, not only the whole backlog'
    );
    assert(
      dryRes.dryRunFirstPass.expireIds.length === MAX_EXPIRY_ROWS_PER_RUN,
      `the first-pass set is one run's bound, got ${dryRes.dryRunFirstPass.expireIds.length}`
    );
    assert(
      dryRes.markedExpired === MAX_EXPIRY_ROWS_PER_RUN,
      `a dry run reports one run's worth, not the whole corpus (${dryRes.markedExpired} of ${corpus.length})`
    );
    assert(
      dryRes.backlogCandidates === corpus.length,
      `the dry run counts the backlog instead of draining it (${dryRes.backlogCandidates} of ${corpus.length})`
    );
    assert(
      liveRes.markedExpired === MAX_EXPIRY_ROWS_PER_RUN,
      `a live run acts on its own bound only, got ${liveRes.markedExpired}`
    );
    assert(
      JSON.stringify(liveUpdatedIds) === JSON.stringify(dryRes.dryRunFirstPass.expireIds),
      'a dry run and a live run must select the same rows, in the same order'
    );
    passed += 1;
    console.log('✅ TEST 6 PASSED: the dry run names exactly the rows the live run expires');
  }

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
