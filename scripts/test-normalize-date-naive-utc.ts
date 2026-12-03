/**
 * Row 38: normalizeDate treats a naive ISO datetime as UTC, never the runner's local
 * timezone (parity with the Python fetchers' _normalize_iso_date). Before this fix,
 * `new Date("2026-11-01 10:30:00")` was parsed in the SERVER's timezone, so the same
 * source date became a different instant per runner (proven by
 * test-first-seen-provenance.ts: "naive date-time is runner-TZ dependent").
 *
 * Run: npx tsx scripts/test-normalize-date-naive-utc.ts
 */
import { normalizeDate } from './utils/sanitizer';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const originalTz = process.env.TZ;
try {
  // 1. Naive ISO datetime is UTC under two very different runner timezones.
  process.env.TZ = 'Asia/Kolkata';
  const kolkata = normalizeDate('2026-11-01 10:30:00');
  process.env.TZ = 'America/New_York';
  const newYork = normalizeDate('2026-11-01 10:30:00');
  process.env.TZ = 'UTC';
  check('naive datetime is identical across runner timezones', kolkata === newYork, { kolkata, newYork });
  check('naive datetime (space form) is assumed UTC', kolkata === '2026-11-01T10:30:00.000Z', kolkata);
  check('naive datetime (T form) is assumed UTC', normalizeDate('2026-11-01T10:30:00') === '2026-11-01T10:30:00.000Z');
  check('naive datetime without seconds is assumed UTC', normalizeDate('2026-11-01 10:30') === '2026-11-01T10:30:00.000Z');

  // 2. Unchanged behaviors (#761 and ECMAScript date-only rule).
  check('missing stays null (#761)', normalizeDate(null) === null && normalizeDate('') === null && normalizeDate('  ') === null);
  check('invalid stays null (#761)', normalizeDate('not a date') === null && normalizeDate('2026-13-40') === null);
  check('explicit offset still converts to UTC', normalizeDate('2026-11-01T10:30:00+05:30') === '2026-11-01T05:00:00.000Z');
  check('Zulu input is unchanged', normalizeDate('2026-11-01T10:30:00Z') === '2026-11-01T10:30:00.000Z');
  check('date-only is UTC midnight (ECMAScript rule)', normalizeDate('2026-11-01') === '2026-11-01T00:00:00.000Z');

  // 3. Non-ISO formats keep the legacy new Date() parse (no silent regression to null).
  check('US-style date keeps legacy parse (not null)', normalizeDate('11/01/2026') !== null, normalizeDate('11/01/2026'));
} finally {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
