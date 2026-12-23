/**
 * The two ingest windows, and the invariant that keeps the reuse one from quietly doing nothing.
 *
 * Why this suite exists (23 Dec 2026). The design review found detail reuse at 0%: the reuse window was 24 hours, the
 * round takes about 60, so a board's stored rows were always outside the window when the board came up again and every
 * detail was refetched - 10,083 detail requests across 1,143 boards, none reused. The fix is two windows with one
 * reader each: the Python set-diff keeps stamping on a short one, the TypeScript reuse rule gets a long one.
 *
 * The failure this suite is here to prevent is the quiet one: a reuse window that is shorter than the round looks
 * exactly like a working feature until you read the counters, and nobody reads the counters until a design review.
 * So the invariant is a test, stated against the measured round time the config file carries, and it fails if the
 * round gets slower or the window gets shorter.
 *
 * Offline: reads the config file and calls pure functions. No database, no network.
 *
 * Run: npx tsx scripts/test-ingest-windows.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_DETAIL_REUSE_WINDOW_HOURS,
  DEFAULT_STAMP_WINDOW_HOURS,
  INGEST_WINDOWS_FILE,
  REUSE_WINDOW_ROUND_MULTIPLE,
  detailReuseWindowHours,
  detailReuseWindowMs,
  ingestWindows,
  observedRoundHours,
  resetWindowCache,
  stampWindowHours,
} from './utils/ingestWindows';
import { DETAIL_REFRESH_PERCENT, detailRefreshSalt, shouldRefreshDetail } from './ingest';

let passed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    console.error(`FAIL ${name}`);
    throw err;
  }
}

function main() {
  const raw = JSON.parse(fs.readFileSync(INGEST_WINDOWS_FILE, 'utf8')) as Record<string, unknown>;

  // -----------------------------------------------------------------------------------------------------------------
  // Two windows, one file, one reader each.
  // -----------------------------------------------------------------------------------------------------------------
  check('the file carries both windows and the measured round', () => {
    assert.ok(fs.existsSync(INGEST_WINDOWS_FILE), 'the file both languages read exists');
    assert.ok(Number(raw.stamp_window_hours) > 0, 'stamp_window_hours is in the file');
    assert.ok(Number(raw.detail_reuse_window_hours) > 0, 'detail_reuse_window_hours is in the file');
    assert.ok(Number(raw.observed_round_hours) > 0, 'observed_round_hours is in the file, so the invariant has a basis');
    assert.ok(!('reuse_window_hours' in raw), 'the single shared key is gone, so nothing can read the wrong window by habit');
  });

  check('each reader returns its own key, not the other one', () => {
    resetWindowCache();
    assert.strictEqual(stampWindowHours(), Number(raw.stamp_window_hours), 'the stamp reader returns stamp_window_hours');
    assert.strictEqual(detailReuseWindowHours(), Number(raw.detail_reuse_window_hours), 'the reuse reader returns detail_reuse_window_hours');
    assert.notStrictEqual(stampWindowHours(), detailReuseWindowHours(), 'and they are not the same number, which is the whole point');
    assert.strictEqual(detailReuseWindowMs(), detailReuseWindowHours() * 3_600_000, 'the ms form is the hours form');
  });

  // -----------------------------------------------------------------------------------------------------------------
  // The invariant: the reuse window must clear the round, and the stamp window must stay clear of the expiry.
  // -----------------------------------------------------------------------------------------------------------------
  check('the reuse window is at least 1.5x the measured round', () => {
    const floor = observedRoundHours() * REUSE_WINDOW_ROUND_MULTIPLE;
    assert.ok(
      detailReuseWindowHours() >= floor,
      `detail_reuse_window_hours is ${detailReuseWindowHours()} and the floor is ${floor} (${REUSE_WINDOW_ROUND_MULTIPLE} x ${observedRoundHours()}h). ` +
        'Below it, a board comes round again after its stored rows have left the window, so nothing is ever reused.'
    );
  });

  check('the reuse window clears a round the deadline skips, which comes round at about twice the round', () => {
    const skipped = observedRoundHours() * 2;
    assert.ok(
      detailReuseWindowHours() > skipped,
      `detail_reuse_window_hours is ${detailReuseWindowHours()} and a skipped round is ${skipped}h; a window at or below it ` +
        'reuses nothing for exactly the boards that run late, which are the slow ones the design review named'
    );
  });

  check('the reuse window is at least the stamp window', () => {
    assert.ok(detailReuseWindowHours() >= stampWindowHours(), 'a reuse window shorter than the stamp window would refetch what the writer just stamped');
  });

  check('both windows stay under the 7-day expiry clock', () => {
    // Cleanup expires a row not seen for 7 days (unseenExpiryDays). A reuse window at or past it would serve a detail
    // for a row cleanup is entitled to delete, and a stamp window near it would stop a live row being stamped.
    const expiryHours = 7 * 24;
    assert.ok(detailReuseWindowHours() < expiryHours, `detail_reuse_window_hours ${detailReuseWindowHours()} < ${expiryHours}`);
    assert.ok(stampWindowHours() < expiryHours, `stamp_window_hours ${stampWindowHours()} < ${expiryHours}`);
    assert.ok(stampWindowHours() <= 24, 'the stamp window is the one that was safe at 24 hours and it stays there');
  });

  check('a broken file falls back to the shipped numbers and does not throw', () => {
    const real = fs.readFileSync(INGEST_WINDOWS_FILE, 'utf8');
    try {
      fs.writeFileSync(INGEST_WINDOWS_FILE, '{ not json');
      resetWindowCache();
      const w = ingestWindows();
      assert.strictEqual(w.detailReuseWindowHours, DEFAULT_DETAIL_REUSE_WINDOW_HOURS);
      assert.strictEqual(w.stampWindowHours, DEFAULT_STAMP_WINDOW_HOURS);
    } finally {
      fs.writeFileSync(INGEST_WINDOWS_FILE, real);
      resetWindowCache();
    }
  });

  // -----------------------------------------------------------------------------------------------------------------
  // The freshness refresh: about a tenth per visit, stable within a visit, different between visits.
  // -----------------------------------------------------------------------------------------------------------------
  const ids = Array.from({ length: 10_000 }, (_, i) => `job-${i}`);

  check('about one stored detail in ten is refreshed per visit', () => {
    const salt = detailRefreshSalt(1_767_000_000_000);
    const refreshed = ids.filter((id) => shouldRefreshDetail(id, salt)).length;
    const expected = ids.length * (DETAIL_REFRESH_PERCENT / 100);
    assert.ok(
      Math.abs(refreshed - expected) <= expected * 0.1,
      `refreshed ${refreshed} of ${ids.length}, expected about ${expected} (+-10%). A rate far off this is a hash that is not uniform, not a tolerance question.`
    );
  });

  check('the choice is stable inside a visit and different across visits', () => {
    const a = detailRefreshSalt(1_767_000_000_000);
    const b = detailRefreshSalt(1_767_000_000_000);
    assert.strictEqual(a, b, 'the same instant gives the same salt, so one run refreshes one set');
    const visitOne = new Set(ids.filter((id) => shouldRefreshDetail(id, 'cycle-1')));
    const visitTwo = new Set(ids.filter((id) => shouldRefreshDetail(id, 'cycle-2')));
    assert.ok(visitOne.size > 0 && visitTwo.size > 0, 'both visits refresh something');
    const overlap = [...visitOne].filter((id) => visitTwo.has(id)).length;
    assert.ok(
      overlap < visitOne.size * 0.2,
      `the two visits overlap on ${overlap} of ${visitOne.size}; a constant salt would overlap on all of them, and then nine tenths of the corpus is never re-read`
    );
  });

  check('a stored body is refreshed on average every ten visits, and the tail is stated rather than assumed', () => {
    // 10% per visit is a rate, not a guarantee: the chance a job is untouched for ten visits is 0.9^10 = 35%, and the
    // mean interval is ten visits. At 12 runs a day that is about 20 hours on average. What must hold is the rate and
    // the long-run coverage, so a body cannot be served forever.
    const sample = ids.slice(0, 500);
    const visits = Array.from({ length: 30 }, (_, v) => `visit-${v}`);
    const covered = sample.filter((id) => visits.some((salt) => shouldRefreshDetail(id, salt))).length;
    assert.ok(
      covered >= sample.length * 0.9,
      `${covered} of ${sample.length} jobs refreshed at least once in 30 visits; 0.9^30 leaves about 4% untouched, so below 90% the rate or the hash is wrong`
    );
    const untouchedTen = sample.filter((id) => visits.slice(0, 10).some((salt) => shouldRefreshDetail(id, salt))).length;
    assert.ok(
      untouchedTen >= sample.length * 0.5,
      `only ${untouchedTen} of ${sample.length} refreshed inside ten visits; a 10% rate gives about 65%, so a much lower number means the hash is clustering`
    );
  });

  check('the salt follows the run, and a run without a cycle id still gets one', () => {
    const saved = process.env.CYCLE_ID;
    // GITHUB_RUN_ID is the salt's second source, and CI always sets it. Clearing only CYCLE_ID left the fallback
    // asserting against a run id in CI and against the hour bucket locally - the cell passed here and failed there
    // for a reason that had nothing to do with the code.
    const savedRunId = process.env.GITHUB_RUN_ID;
    try {
      process.env.CYCLE_ID = 'cleanup-42';
      assert.strictEqual(detailRefreshSalt(), 'cleanup-42', 'the cycle id is the salt when it is set');
      delete process.env.CYCLE_ID;
      delete process.env.GITHUB_RUN_ID;
      const hourly = detailRefreshSalt(1_767_000_000_000);
      assert.match(hourly, /^hour-\d+$/, 'without one, the hour bucket stands in, so runs an hour apart differ');
      assert.notStrictEqual(hourly, detailRefreshSalt(1_767_000_000_000 + 3_600_000), 'and the next hour is a different salt');
    } finally {
      if (saved === undefined) delete process.env.CYCLE_ID;
      else process.env.CYCLE_ID = saved;
      if (savedRunId === undefined) delete process.env.GITHUB_RUN_ID;
      else process.env.GITHUB_RUN_ID = savedRunId;
    }
  });

  console.log(`${passed} ingest-window checks passed. Config file and pure functions only, no database or network.`);
}

main();
