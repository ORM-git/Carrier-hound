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
import { describe, expect, it, vi } from 'vitest';
import { normalizeDate } from '../../../../scripts/utils/sanitizer';
import { parseCareerPlugPostedAt } from '../../../../scripts/adapters/careerplug';
import { OracleCloudAdapter } from '../../../../scripts/adapters/oracle';
import { parseRipplingPostedAt } from '../../../../scripts/adapters/rippling';
import { politeFetchJson } from '../../../../scripts/utils/polite-fetch';
import { normalizeDateWithProvenance } from '@/lib/jobs/dateProvenance';

vi.mock('../../../../scripts/utils/polite-fetch', () => ({ politeFetch: vi.fn(), politeFetchText: vi.fn(), politeFetchJson: vi.fn() }));

const iso = (s: string) => normalizeDateWithProvenance(s).iso;

describe('row 168: the named Indian zone', () => {
  it('uses a parenthesised zone on both posting-date paths', () => {
    for (const zone of ['(IST)', '( ist )', '(India Standard Time)', '(Asia/Kolkata)']) {
      const input = 'Jan 15, 2026 10:30 ' + zone;
      expect(normalizeDate(input)).toBe('2026-01-15T05:00:00.000Z');
      expect(parseRipplingPostedAt({ createdOn: input })).toBe('2026-01-15T05:00:00.000Z');
      expect(normalizeDateWithProvenance(input)).toEqual({
        iso: '2026-01-15T05:00:00.000Z', tzProvenance: 'explicit-offset',
      });
    }
    expect(normalizeDate('Jan 15, 2026 10:30 +0200 (IST)')).toBe('2026-01-15T08:30:00.000Z');
  });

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

describe('row 168: every door reads a named zone, with or without a clock time', () => {
  it('reads a date with a zone and no time as the same date with the numeric offset', () => {
    for (const date of ['Jan 15, 2026', '15 January 2026', '2026-01-15', 'Thu, 15 Jan 2026']) {
      for (const zone of ['IST', 'ist', 'India Standard Time', 'Asia/Kolkata']) {
        expect(normalizeDate(`${date} ${zone}`), `${date} ${zone}`).toBe(normalizeDate(`${date} GMT+0530`));
        expect(iso(`${date} ${zone}`)).toBe('2026-01-14T18:30:00.000Z');
      }
    }
  });

  it('reads the full names of the Indian zone as IST', () => {
    expect(normalizeDate('Jan 15, 2026 10:30 India Standard Time')).toBe('2026-01-15T05:00:00.000Z');
    expect(normalizeDate('2026-01-15T10:30:00 Asia/Kolkata')).toBe('2026-01-15T05:00:00.000Z');
  });

  it('keeps the posting date of a CareerPlug, a Rippling and an Oracle row, in the right order', async () => {
    const zoned = 'Jan 15, 2026 10:30 IST';
    const ld = (datePosted: string) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', datePosted })}</script>`;
    expect(parseCareerPlugPostedAt(ld(zoned))).toBe('2026-01-15T05:00:00.000Z');
    expect(parseRipplingPostedAt({ createdOn: zoned })).toBe('2026-01-15T05:00:00.000Z');

    // Newest first by posted_at, as the feed sorts: 10:30 IST is between 04:00Z and 06:00Z.
    const dates = ['2026-01-15T04:00:00Z', zoned, '2026-01-15T06:00:00Z'];
    vi.mocked(politeFetchJson).mockImplementation(async (url: any) => (String(url).includes('RequisitionDetails') ? {} : {
      items: [{ TotalJobsCount: 3, requisitionList: dates.map((PostedDate, i) => ({ Id: String(i), Title: `Engineer ${i}`, PostedDate, PrimaryLocation: 'Pune, India' })) }],
    }) as any);
    const rows = await new OracleCloudAdapter().fetchJobs({ name: 'Acme', target: 'acme.fa.us2.oraclecloud.com:CX_1', type: 'oracle' } as any);
    const newestFirst = [...rows].sort((a, b) => Date.parse(b.posted_at as string) - Date.parse(a.posted_at as string));
    expect(newestFirst.map((r) => r.posted_at)).toEqual(['2026-01-15T06:00:00.000Z', '2026-01-15T05:00:00.000Z', '2026-01-15T04:00:00.000Z']);
  });
});

describe('row 168: a date that parsed before parses to the same instant', () => {
  // Every value below is what the parser answered on the base commit.
  it.each([
    ['2026-01-15', '2026-01-15T00:00:00.000Z'],
    ['2026-01-15T10:30:00', '2026-01-15T10:30:00.000Z'],
    ['2026-01-15T10:30:00Z', '2026-01-15T10:30:00.000Z'],
    ['2026-12-11T14:19:35+00:00', '2026-12-11T14:19:35.000Z'],
    ['2026-01-15T10:30:00.123456', '2026-01-15T10:30:00.123Z'],
    ['2026-01-15T10:30:00.123456+05:30', '2026-01-15T05:00:00.123Z'],
    ['2026-01-15 10:30:00', '2026-01-15T10:30:00.000Z'],
    ['Jan 15, 2026', '2026-01-15T00:00:00.000Z'],
    ['01/15/2026', '2026-01-15T00:00:00.000Z'],
    ['15 Jan 2026 10:30', '2026-01-15T10:30:00.000Z'],
    ['Thu, 15 Jan 2026 10:30:00 GMT', '2026-01-15T10:30:00.000Z'],
    ['Thu, 15 Jan 2026 10:30:00 +0000', '2026-01-15T10:30:00.000Z'],
    ['Jan 15, 2026 10:30 PST', '2026-01-15T18:30:00.000Z'],
    ['Jan 15, 2026 GMT+0500', '2026-01-14T19:00:00.000Z'],
    ['Jan 15, 2026 AST', null],
    ['not a date', null],
  ])('%s', (input, expected) => {
    expect(normalizeDate(input)).toBe(expected);
    // The CareerPlug, Rippling and Oracle doors now read through the same parser.
    expect(parseRipplingPostedAt({ createdOn: input })).toBe(expected);
  });
});
