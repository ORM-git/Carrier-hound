/**
 * Row 168, continued. The row's own case - `normalizeDate("Jan 15, 2026 10:30 IST")` returning null because V8 does
 * not know the abbreviation - was fixed when NAMED_ZONE_OFFSETS and resolveNamedZone landed. These cells pin that fix
 * and close the hole next to it, which the same read found and which is worse than the null the row was filed for.
 *
 * `Jan 15, 2026 10:30 GMT+5:30` names an exact instant. The offset matcher wanted two digits in the hour, so the
 * string matched neither the offset branch nor the zone branch: the provenance lane called it unsupported and
 * returned null, and the legacy lane appended " UTC" to it, V8 read the wall clock and ignored the offset, and
 * `normalizeDate` answered 10:30Z - five and a half hours wrong, with nothing saying so. A null is recoverable; a
 * wrong instant is a lie in the corpus, so the two lanes are also pinned against each other here.
 */
import { describe, expect, it } from 'vitest';
import { normalizeDate } from '../../../../scripts/utils/sanitizer';
import { normalizeDateWithProvenance } from '@/lib/jobs/dateProvenance';

const iso = (s: string) => normalizeDateWithProvenance(s).iso;

describe('row 168: the named Indian zone', () => {
  it('reads IST as India (+05:30), on every shape a board prints', () => {
    // 10:30 IST is 05:00Z. The runtime knows none of these strings.
    expect(normalizeDate('Jan 15, 2026 10:30 IST')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('15 Jan 2026 10:30 IST')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 IST,')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 AM IST')).toBe('2026-01-15T05:00:00.000Z');
    // And it says so: the zone is the string's own, not a guess from the runner's clock.
    expect(normalizeDateWithProvenance('Jan 15, 2026 10:30 IST')).toEqual({
      iso: '2026-01-15T05:00:00.000Z',
      tzProvenance: 'explicit-offset',
    });
  });
});

describe('a one-digit hour in an offset is still an offset', () => {
  it('does not read GMT+5:30 as a wall clock in UTC', () => {
    // The failing case: 10:30 at +05:30 is 05:00Z. Answering 10:30Z is a five-and-a-half-hour error that no null
    // would have caused.
    expect(normalizeDate('Jan 15, 2026 10:30 GMT+5:30')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 +5:30')).toBe('2026-01-15T05:00:00.000Z');
    // Midnight, when the string carries no time of day: 00:00 at +05:30 is 18:30Z the day before.
    expect(normalizeDate('Jan 15, 2026 GMT+5:30')).toBe('2026-01-14T18:30:00.000Z');
    // Two-digit and colon-less forms keep working, and are the same instant.
    expect(normalizeDate('Jan 15, 2026 10:30 GMT+05:30')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 GMT+0530')).toBe('2026-01-15T05:00:00.000Z');
    // A negative one-digit hour too, so the fix is not written for one sign.
    expect(normalizeDate('Jan 15, 2026 10:30 GMT-5:00')).toBe('2026-01-15T15:30:00.000Z');
  });

  it('reports the offset as the string\'s own, in both lanes, so the two cannot disagree', () => {
    for (const s of [
      'Jan 15, 2026 10:30 GMT+5:30',
      'Jan 15, 2026 10:30 +5:30',
      'Jan 15, 2026 10:30 GMT-5:00',
      'Jan 15, 2026 10:30 IST',
      'Jan 15, 2026 10:30 PKT',
    ]) {
      expect(iso(s), `${s} has no explicit-offset provenance`).not.toBeNull();
      expect(normalizeDateWithProvenance(s).tzProvenance, `${s} was not read as an exact instant`).toBe('explicit-offset');
      // The one number a reader can be shown, whichever lane asked.
      expect(normalizeDate(s), `${s} disagrees between the lanes`).toBe(iso(s));
    }
  });
});

describe('the abbreviations the sources print', () => {
  it('reads the South and South-East Asian zones by their real offsets', () => {
    // 10:30 local, converted: PKT +05:00, NPT +05:45, BDT +06:00, SGT/HKT +08:00, JST +09:00.
    expect(normalizeDate('Jan 15, 2026 10:30 PKT')).toBe('2026-01-15T05:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 NPT')).toBe('2026-01-15T04:45:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 BDT')).toBe('2026-01-15T04:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 SGT')).toBe('2026-01-15T02:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 HKT')).toBe('2026-01-15T02:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30 JST')).toBe('2026-01-15T01:30:00.000Z');
  });

  it('leaves an abbreviation it cannot resolve as null, never as a guess', () => {
    // AST is Atlantic and Arabia seven hours apart, and is deliberately not in the table. A null date is recoverable;
    // a wrong one is a lie in the corpus.
    expect(normalizeDate('Jan 15, 2026 10:30 AST')).toBeNull();
    expect(normalizeDate('Jan 15, 2026 10:30 XYZ')).toBeNull();
  });
});
