/**
 * Row 168: a date carrying a named zone must normalise to the right instant.
 *
 * The defect: normalizeDate("Jan 15, 2026 10:30 IST") returned null because the legacy fallback treats a
 * trailing 2-5 letter token as a zone and hands the string to new Date(), which knows only GMT, UTC, the US
 * abbreviations and UTC+05:30 - so the string was Invalid Date, the last resort was Invalid Date too, and
 * posted_at was dropped on every row a board dated this way. The same instant written "GMT+0530" worked.
 *
 * Every cell below is an instant computed by hand from the offset the abbreviation names, not from this
 * code's output. The two runner-timezone cells are the point of the row: the same string must not parse
 * differently on a machine in Kolkata and a machine in UTC.
 *
 * Run: npx tsx scripts/test-named-zone-dates.ts
 */
import { normalizeDate } from './utils/sanitizer';
import { normalizeDateWithProvenance } from '../src/lib/jobs/dateProvenance';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

// "Jan 15, 2026 10:30 <ZONE>" for each zone added, and the UTC instant that wall clock really is.
const ZONE_CELLS: Array<[string, string]> = [
  ['IST', '2026-01-15T05:00:00.000Z'], // India +05:30 - the row's own case
  ['IST', '2026-01-15T05:00:00.000Z'],
  ['BST', '2026-01-15T09:30:00.000Z'], // British Summer +01:00
  ['CET', '2026-01-15T09:30:00.000Z'],
  ['CEST', '2026-01-15T08:30:00.000Z'],
  ['EET', '2026-01-15T08:30:00.000Z'],
  ['EEST', '2026-01-15T07:30:00.000Z'],
  ['MSK', '2026-01-15T07:30:00.000Z'],
  ['PKT', '2026-01-15T05:30:00.000Z'],
  ['NPT', '2026-01-15T04:45:00.000Z'], // +05:45, the quarter-hour zone
  ['BDT', '2026-01-15T04:30:00.000Z'],
  ['ICT', '2026-01-15T03:30:00.000Z'],
  ['WIB', '2026-01-15T03:30:00.000Z'],
  ['SGT', '2026-01-15T02:30:00.000Z'],
  ['HKT', '2026-01-15T02:30:00.000Z'],
  ['MYT', '2026-01-15T02:30:00.000Z'],
  ['PHT', '2026-01-15T02:30:00.000Z'],
  ['JST', '2026-01-15T01:30:00.000Z'],
  ['KST', '2026-01-15T01:30:00.000Z'],
  ['AWST', '2026-01-15T02:30:00.000Z'],
  ['ACST', '2026-01-15T01:00:00.000Z'], // +09:30
  ["ACDT", "2026-01-15T00:00:00.000Z"], // +10:30
  ['AEST', '2026-01-15T00:30:00.000Z'],
  ['AEDT', '2026-01-14T23:30:00.000Z'],
  ['CHST', '2026-01-15T00:30:00.000Z'],
  ['NZST', '2026-01-14T22:30:00.000Z'],
  ['NZDT', '2026-01-14T21:30:00.000Z'],
  ['WAT', '2026-01-15T09:30:00.000Z'],
  ['CAT', '2026-01-15T08:30:00.000Z'],
  ['SAST', '2026-01-15T08:30:00.000Z'],
  ['EAT', '2026-01-15T07:30:00.000Z'],
  ['NST', '2026-01-15T14:00:00.000Z'], // -03:30
  ['BRT', '2026-01-15T13:30:00.000Z'],
  ['ART', '2026-01-15T13:30:00.000Z'],
  ['CLT', '2026-01-15T14:30:00.000Z'],
  ['COT', '2026-01-15T15:30:00.000Z'],
  ['PET', '2026-01-15T15:30:00.000Z'],
  ['EST', '2026-01-15T15:30:00.000Z'],
  ['EDT', '2026-01-15T14:30:00.000Z'],
  ['CST', '2026-01-15T16:30:00.000Z'], // US Central, which is how the runtime itself reads CST
  ['CDT', '2026-01-15T15:30:00.000Z'],
  ['MST', '2026-01-15T17:30:00.000Z'],
  ['MDT', '2026-01-15T16:30:00.000Z'],
  ['PST', '2026-01-15T18:30:00.000Z'],
  ['PDT', '2026-01-15T17:30:00.000Z'],
  ['AKST', '2026-01-15T19:30:00.000Z'],
  ['AKDT', '2026-01-15T18:30:00.000Z'],
  ['HST', '2026-01-15T20:30:00.000Z'],
  ['UTC', '2026-01-15T10:30:00.000Z'],
  ['GMT', '2026-01-15T10:30:00.000Z'],
];

const originalTz = process.env.TZ;
try {
  // 1. One cell per zone, month-name format.
  for (const [zone, expected] of ZONE_CELLS) {
    const actual = normalizeDate(`Jan 15, 2026 10:30 ${zone}`);
    check(`Jan 15, 2026 10:30 ${zone} -> ${expected}`, actual === expected, actual);
  }

  // 2. The same instant in the shapes a board actually sends.
  check('ISO with a named zone', normalizeDate('2026-01-15T10:30:00 IST') === '2026-01-15T05:00:00.000Z', normalizeDate('2026-01-15T10:30:00 IST'));
  check('ISO with a space and a named zone', normalizeDate('2026-01-15 10:30:00 IST') === '2026-01-15T05:00:00.000Z', normalizeDate('2026-01-15 10:30:00 IST'));
  check('day-first with a named zone', normalizeDate('15 Jan 2026 10:30 IST') === '2026-01-15T05:00:00.000Z', normalizeDate('15 Jan 2026 10:30 IST'));
  check('lowercase zone is the same zone', normalizeDate('Jan 15, 2026 10:30 ist') === '2026-01-15T05:00:00.000Z', normalizeDate('Jan 15, 2026 10:30 ist'));
  check('trailing comma after the zone still resolves', normalizeDate('Jan 15, 2026 10:30 IST,') === '2026-01-15T05:00:00.000Z', normalizeDate('Jan 15, 2026 10:30 IST,'));

  // 3. A named zone names an exact instant, so its provenance is explicit-offset, not unsupported-format.
  const istProvenance = normalizeDateWithProvenance('2026-01-15T10:30:00 IST');
  check('named zone is explicit-offset provenance', istProvenance.tzProvenance === 'explicit-offset' && istProvenance.iso === '2026-01-15T05:00:00.000Z', istProvenance);

  // 4. The row's contrast case, which already worked: a numeric offset in the same format.
  check('GMT+0530 still works', normalizeDate('Jan 15, 2026 10:30 GMT+0530') === '2026-01-15T05:00:00.000Z', normalizeDate('Jan 15, 2026 10:30 GMT+0530'));
  check('UTC+05:30 still works', normalizeDate('Jan 15, 2026 10:30 UTC+05:30') === '2026-01-15T05:00:00.000Z', normalizeDate('Jan 15, 2026 10:30 UTC+05:30'));

  // 5. No guessing: an abbreviation outside the table stays null. AST is the deliberate omission (Atlantic
  //    -04:00 vs Arabia +03:00, seven hours apart), and XYZ is not a zone at all.
  check('unknown abbreviation stays null', normalizeDate('Jan 15, 2026 10:30 XYZ') === null, normalizeDate('Jan 15, 2026 10:30 XYZ'));
  check('ambiguous AST is not guessed', normalizeDate('Jan 15, 2026 10:30 AST') === null, normalizeDate('Jan 15, 2026 10:30 AST'));
  check('nonsense stays null', normalizeDate('not a date IST') === null, normalizeDate('not a date IST'));

  // 6. Nothing else moved: a naive date is still UTC midnight-of-day rule / UTC assumption.
  check('naive month-name date is still UTC', normalizeDate('Jan 15, 2026 10:30') === '2026-01-15T10:30:00.000Z', normalizeDate('Jan 15, 2026 10:30'));
  check('date-only is still UTC midnight', normalizeDate('2026-01-15') === '2026-01-15T00:00:00.000Z', normalizeDate('2026-01-15'));

  // 7. The row's real failure mode: the same string on two different runners.
  process.env.TZ = 'Asia/Kolkata';
  const kolkata = normalizeDate('Jan 15, 2026 10:30 IST');
  const kolkataIso = normalizeDate('2026-01-15T10:30:00 IST');
  process.env.TZ = 'UTC';
  const utc = normalizeDate('Jan 15, 2026 10:30 IST');
  const utcIso = normalizeDate('2026-01-15T10:30:00 IST');
  process.env.TZ = 'America/New_York';
  const newYork = normalizeDate('Jan 15, 2026 10:30 IST');
  check('named zone parses the same under TZ=Asia/Kolkata and TZ=UTC', kolkata === utc && kolkata === '2026-01-15T05:00:00.000Z', { kolkata, utc });
  check('ISO named zone parses the same under TZ=Asia/Kolkata and TZ=UTC', kolkataIso === utcIso && kolkataIso === '2026-01-15T05:00:00.000Z', { kolkataIso, utcIso });
  check('named zone parses the same under TZ=America/New_York', newYork === '2026-01-15T05:00:00.000Z', newYork);
} finally {
  if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz;
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
