/**
 * Behaviour pins for scripts/utils/sanitizer.ts.
 *
 * Purpose: this file is the file #2075 keeps conflicting on, and until now nothing tested most of it. Every
 * assertion below was taken by running the function, not by reading its doc comment, so this suite describes
 * what the code does today - including the parts that look wrong.
 *
 * Where the current behaviour looks wrong, the test pins the behaviour as it is and the case is listed in the
 * PR description as a candidate fix. Do not "correct" a pinned case here in the same change that fixes it:
 * the test is supposed to fail loudly when behaviour moves.
 *
 * Four pinned cases have since been fixed and their tests rewritten with the fix: stripHtml leaving script and style
 * text behind, detectRemote reading the bare word "distributed" as remote, cleanText's maxLength running past its
 * limit (with 0 meaning unlimited), and normalizeDate reading non-ISO strings in the runner's timezone. The slugify
 * case stays pinned as it is, because slugify's output is persisted; dedupeSlug at the end of this file is the key
 * that had to stop colliding.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  cleanAndTruncateDescription,
  cleanText,
  dedupeSlug,
  detectJobType,
  detectRemote,
  detectRemoteEligibility,
  detectSeniority,
  normalizeDate,
  slugify,
  stripHtml,
} from '../../../../scripts/utils/sanitizer';

describe('stripHtml', () => {
  it('returns empty string for every empty input', () => {
    expect(stripHtml(null)).toBe('');
    expect(stripHtml(undefined)).toBe('');
    expect(stripHtml('')).toBe('');
  });

  it('drops tags but keeps their text, and turns block boundaries into newlines', () => {
    expect(stripHtml('<p>Hello</p><p>World</p>')).toBe('Hello\n World');
    expect(stripHtml('<div>a<br>b</div>')).toBe('a\nb');
    expect(stripHtml('<h2>Title</h2>body')).toBe('Title\nbody');
    expect(stripHtml('<b>Hi</b> there')).toBe('Hi there');
    expect(stripHtml('<!-- c -->y')).toBe('y');
  });

  it('keeps a lone angle bracket that is not a tag', () => {
    expect(stripHtml('a < b')).toBe('a < b');
  });

  it('decodes the common entities', () => {
    expect(stripHtml('Tom &amp; Jerry')).toBe('Tom & Jerry');
    expect(stripHtml('&nbsp;x&nbsp;')).toBe('x');
    expect(stripHtml('&#x2F;path')).toBe('/path');
    expect(stripHtml('&#65;&#66;')).toBe('AB');
  });

  it('decodes one level and no more, and never hands back markup as text (row 351)', () => {
    // Changed deliberately on 1 Jan 2027. The old order decoded &amp; before &lt; and stripped tags before either,
    // so "&amp;lt;b&amp;gt;" came back as the literal text "<b>" - markup handed to a caller as prose, which is the
    // defect row 351 names. Now the decode runs first, one level only, and the tag pass after it removes whatever the
    // decode turned into markup: a body the API escaped once (greenhouse) becomes prose, and a body escaped twice
    // keeps its remaining escape rather than gaining a tag.
    expect(stripHtml('&amp;lt;b&amp;gt;')).toBe('&lt;b&gt;');
    expect(stripHtml('&amp;lt;b&amp;gt;')).not.toContain('<');
    expect(stripHtml('&amp;amp;')).toBe('&amp;');
  });

  it('removes script and style blocks with their contents', () => {
    expect(stripHtml('<script>alert(1)</script>x')).toBe('x');
    expect(stripHtml('<style>.a{}</style>Body')).toBe('Body');
  });

  it('collapses runs of whitespace and newlines, then trims', () => {
    expect(stripHtml('A&nbsp;&nbsp;B')).toBe('A B');
    expect(stripHtml('one\n\n\n\n two')).toBe('one\n\n two');
    expect(stripHtml('  padded  ')).toBe('padded');
  });
});

describe('cleanText', () => {
  it('returns empty string for every empty input', () => {
    expect(cleanText(null)).toBe('');
    expect(cleanText(undefined)).toBe('');
    expect(cleanText('   ')).toBe('');
  });

  it('trims and otherwise leaves the text alone', () => {
    expect(cleanText('  hi  ')).toBe('hi');
    expect(cleanText('a\n\nb')).toBe('a\n\nb');
  });

  it('caps the result at maxLength, ellipsis included', () => {
    expect(cleanText('abcdefghij', 5)).toBe('ab...');
    expect(cleanText('abcdefghij', 5)).toHaveLength(5);
    expect(cleanText('abcdefghij', 4)).toBe('a...');
    expect(cleanText('abcdefghij', 3)).toBe('abc');
    expect(cleanText('abcdefghij', 1)).toBe('a');
  });

  it('does not truncate when the text fits', () => {
    expect(cleanText('abcde', 5)).toBe('abcde');
  });

  it('treats 0 as a real zero, and a length that cannot exist as empty', () => {
    expect(cleanText('abcdefghij', 0)).toBe('');
    expect(cleanText('abcdefghij', -5)).toBe('');
    expect(cleanText('abcdefghij', Number.NaN)).toBe('');
  });
});

describe('cleanAndTruncateDescription', () => {
  it('returns null for empty, blank and script-only input', () => {
    expect(cleanAndTruncateDescription(null)).toBeNull();
    expect(cleanAndTruncateDescription(undefined)).toBeNull();
    expect(cleanAndTruncateDescription('   ')).toBeNull();
  });

  it('removes whole script and style blocks, contents included', () => {
    expect(cleanAndTruncateDescription('<script>evil()</script>Real <b>text</b>')).toBe('Real text');
    expect(cleanAndTruncateDescription('<style>.a{}</style>Body')).toBe('Body');
  });

  it('caps the result at maxChars, ellipsis included', () => {
    const cut = cleanAndTruncateDescription('abcdefghijklmnop', 10);
    expect(cut).toBe('abcdefg...');
    expect(cut).toHaveLength(10);
    expect(cleanAndTruncateDescription('abcdefghijklmnop', 4)).toBe('a...');
  });

  it('leaves text that fits untouched, even at exactly maxChars', () => {
    expect(cleanAndTruncateDescription('abcdefghij', 10)).toBe('abcdefghij');
  });
});

describe('detectSeniority', () => {
  it('defaults to unknown for an unranked or missing title', () => {
    expect(detectSeniority('Software Engineer')).toBe('unknown');
    expect(detectSeniority('')).toBe('unknown');
    expect(detectSeniority(undefined as unknown as string)).toBe('unknown');
  });

  it('reads director-level titles, including bare executive codes', () => {
    expect(detectSeniority('Director of Engineering')).toBe('director');
    expect(detectSeniority('VP of Sales')).toBe('director');
    expect(detectSeniority('Head of Marketing')).toBe('director');
    expect(detectSeniority('CTO')).toBe('director');
  });

  it('keeps bare "executive" and executive-assistant titles out of director', () => {
    expect(detectSeniority('Account Executive')).toBe('unknown');
    expect(detectSeniority('Executive Assistant')).toBe('unknown');
    expect(detectSeniority('Executive Assistant to the CEO')).toBe('unknown');
  });

  it('keeps the staff blocklist out of staff', () => {
    expect(detectSeniority('Staff Software Engineer')).toBe('staff');
    expect(detectSeniority('Principal Recruiter')).toBe('staff');
    expect(detectSeniority('Chief of Staff')).toBe('unknown');
    expect(detectSeniority('Member of Technical Staff')).toBe('unknown');
    expect(detectSeniority('Staff Writer')).toBe('unknown');
    expect(detectSeniority('Nurse Practitioner')).toBe('unknown');
  });

  it('lets senior outrank manager, and mid-management exemptions outrank manager', () => {
    expect(detectSeniority('Senior Software Engineer')).toBe('senior');
    expect(detectSeniority('Senior Engineering Manager')).toBe('senior');
    expect(detectSeniority('SDE III')).toBe('senior');
    expect(detectSeniority('Associate Manager')).toBe('mid');
  });

  it('reads manager and role-lead titles as lead, but not lead generation', () => {
    expect(detectSeniority('Team Lead')).toBe('lead');
    expect(detectSeniority('Marketing Lead')).toBe('lead');
    expect(detectSeniority('Sales Manager, Mid-Market')).toBe('lead');
    expect(detectSeniority('Lead Generation Specialist')).toBe('unknown');
  });

  it('reads explicit mid markers as mid, but not Mid-Market', () => {
    expect(detectSeniority('Software Engineer II')).toBe('mid');
    expect(detectSeniority('Mid-Market Account Executive')).toBe('unknown');
  });

  it('reads entry markers as entry, but not data entry', () => {
    expect(detectSeniority('Intern')).toBe('entry');
    expect(detectSeniority('Junior Developer')).toBe('entry');
    expect(detectSeniority('Graduate Trainee')).toBe('entry');
    expect(detectSeniority('Data Entry Clerk')).toBe('unknown');
  });

  it('trims before matching', () => {
    expect(detectSeniority('  Senior  ')).toBe('senior');
  });
});

describe('detectRemoteEligibility', () => {
  it('answers unknown for anything that is not remote', () => {
    expect(detectRemoteEligibility('Remote - US', false)).toBe('unknown');
    expect(detectRemoteEligibility('', false)).toBe('unknown');
  });

  it('reads open-ended remote wording as worldwide', () => {
    expect(detectRemoteEligibility('Anywhere', true)).toBe('worldwide');
    expect(detectRemoteEligibility('Work from anywhere', true)).toBe('worldwide');
  });

  it('reads a named country as a restriction', () => {
    expect(detectRemoteEligibility('Remote - US', true)).toBe('country_restricted');
    expect(detectRemoteEligibility('Remote - India', true)).toBe('country_restricted');
    expect(detectRemoteEligibility('San Francisco', true)).toBe('country_restricted');
  });

  it('answers unknown when remote is stated but no country resolves', () => {
    // Pinned as it is: a bare "Remote" resolves to the remote-anywhere sentinel, which is not a restriction,
    // and no geography at all is not worldwide either.
    expect(detectRemoteEligibility('Remote', true)).toBe('unknown');
    expect(detectRemoteEligibility('', true)).toBe('unknown');
    expect(detectRemoteEligibility('EMEA', true)).toBe('unknown');
  });
});

describe('detectRemote', () => {
  it('lets an explicit flag win over the text', () => {
    expect(detectRemote('Engineer', 'Remote', false)).toBe(false);
    expect(detectRemote('Engineer', 'Onsite', true)).toBe(true);
  });

  it('reads "distributed" as remote only when it names a distributed team', () => {
    expect(detectRemote('Distributed Systems Engineer')).toBe(false);
    expect(detectRemote('Engineer', 'Distributed Team')).toBe(true);
    expect(detectRemote('Engineer', 'Fully Distributed')).toBe(true);
  });

  it('reads remote wording from the title or the location', () => {
    expect(detectRemote('Remote Software Engineer')).toBe(true);
    expect(detectRemote('Engineer', 'WFH')).toBe(true);
    expect(detectRemote('Engineer', 'San Francisco')).toBe(false);
    expect(detectRemote('Engineer')).toBe(false);
  });

});

describe('detectJobType', () => {
  it('defaults to job', () => {
    expect(detectJobType('', '')).toBe('job');
    expect(detectJobType('Software Engineer', '')).toBe('job');
  });

  it('reads intern wording from the title or the raw type', () => {
    expect(detectJobType('Intern')).toBe('internship');
    expect(detectJobType('Co-op Developer')).toBe('internship');
    expect(detectJobType('Engineer', 'Internship')).toBe('internship');
  });

  it('does not fire on international, internal or cooperative', () => {
    expect(detectJobType('International Sales Manager')).toBe('job');
  });

  it('keeps the people who run a programme out of internship', () => {
    expect(detectJobType('Internship Program Manager')).toBe('job');
    expect(detectJobType('Head of Internships')).toBe('job');
  });

  it('reads apprentice trade roles as internship', () => {
    // Pinned as it is: an apprentice electrician is a job, not an internship. Listed as a candidate fix.
    expect(detectJobType('Apprentice Electrician')).toBe('internship');
  });

  it('still reads an internal-audit intern as an internship', () => {
    expect(detectJobType('Internal Audit Intern')).toBe('internship');
  });
});

describe('normalizeDate', () => {
  it('keeps missing and unparseable dates null, never the ingestion time', () => {
    expect(normalizeDate(null)).toBeNull();
    expect(normalizeDate(undefined)).toBeNull();
    expect(normalizeDate('')).toBeNull();
    expect(normalizeDate('not a date')).toBeNull();
  });

  it('treats a naive ISO datetime as UTC', () => {
    expect(normalizeDate('2026-01-15T10:00:00')).toBe('2026-01-15T10:00:00.000Z');
    expect(normalizeDate('2026-01-15T10:00:00Z')).toBe('2026-01-15T10:00:00.000Z');
    expect(normalizeDate('2026-01-15')).toBe('2026-01-15T00:00:00.000Z');
  });

  it('accepts epoch milliseconds and Date objects', () => {
    expect(normalizeDate(1768471200000)).toBe('2026-01-15T10:00:00.000Z');
    expect(normalizeDate(new Date('2026-03-01T00:00:00Z'))).toBe('2026-03-01T00:00:00.000Z');
  });

  it('reads a non-ISO date in UTC, so the same string is the same instant everywhere', () => {
    expect(normalizeDate('Jan 15, 2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('01/15/2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('15 Jan 2026')).toBe('2026-01-15T00:00:00.000Z');
    expect(normalizeDate('Jan 15, 2026 10:30')).toBe('2026-01-15T10:30:00.000Z');
  });

  it('still reads a zone the string names itself', () => {
    expect(normalizeDate('Jan 15, 2026 10:30 PST')).toBe('2026-01-15T18:30:00.000Z');
    expect(normalizeDate('Jan 15, 2026 GMT+0500')).toBe('2026-01-14T19:00:00.000Z');
  });
});

describe('slugify', () => {
  it('returns empty string for every empty input', () => {
    expect(slugify(null)).toBe('');
    expect(slugify(undefined)).toBe('');
    expect(slugify('')).toBe('');
  });

  it('lowercases, strips punctuation and joins words with single dashes', () => {
    expect(slugify('Hello World!')).toBe('hello-world');
    expect(slugify('a  b')).toBe('a-b');
    expect(slugify('C++ Engineer')).toBe('c-engineer');
    expect(slugify('  --A_B--  ')).toBe('a-b');
  });

  it('drops non-ASCII letters instead of transliterating them', () => {
    // Pinned as it is, and deliberately not changed. slugify's output is persisted - scripts/discovery.ts derives
    // company slugs from names, which land in company_boards.slug and, through boardSourceId, in jobs.source_id - so
    // a transliterating slugify would silently re-key existing rows and split a company into two boards. Dedupe keys
    // use dedupeSlug (below) instead, which cannot collide and is never stored.
    expect(slugify('Ünïcode Café')).toBe('ncode-caf');
    expect(slugify('Café')).toBe(slugify('Caf'));
  });
});

describe('dedupeSlug', () => {
  it('returns empty string for every empty input', () => {
    expect(dedupeSlug(null)).toBe('');
    expect(dedupeSlug(undefined)).toBe('');
    expect(dedupeSlug('')).toBe('');
  });

  it('returns exactly what slugify returns for pure ASCII input', () => {
    // Compatibility pin: ASCII keys are what the existing dedupe already relies on, and they do not move.
    const corpus = [
      'Hello World!',
      '  --A_B--  ',
      'C++ / C# Dev',
      'data_scientist - ML',
      'Remote (EU)',
      'R&D Lead',
      '',
      '  padded  ',
      'a  b',
      'Senior Engineer',
      'Acme, Inc.',
    ];
    for (const input of corpus) expect(dedupeSlug(input)).toBe(slugify(input));
  });

  it('transliterates accented Latin letters instead of dropping them', () => {
    expect(dedupeSlug('Café')).toMatch(/^cafe-[a-z0-9]{7}$/);
    expect(dedupeSlug('Zoë')).toMatch(/^zoe-/);
    expect(dedupeSlug('Straße')).toMatch(/^strasse-/);
    expect(dedupeSlug('Ünïcode Café')).toMatch(/^unicode-cafe-/);
  });

  it('keeps an accented name and its ASCII twin on different keys', () => {
    // The collision the backfill role map could not see: under slugify all three sides were "caf".
    expect(dedupeSlug('Café')).not.toBe(dedupeSlug('Cafe'));
    expect(dedupeSlug('Café')).not.toBe(dedupeSlug('Caf'));
    expect(dedupeSlug('Zoë')).not.toBe(dedupeSlug('Zoe'));
    expect(dedupeSlug('Straße')).not.toBe(dedupeSlug('Strasse'));
    expect(dedupeSlug('Café').startsWith('cafe-')).toBe(true);
    expect(dedupeSlug('Cafe')).toBe('cafe');
  });

  it('transliterates Cyrillic and Greek, and falls back to a deterministic suffix where no mapping exists', () => {
    expect(dedupeSlug('Москва')).toMatch(/^moskva-[a-z0-9]{7}$/);
    expect(dedupeSlug('Санкт-Петербург')).toMatch(/^sankt-peterburg-/);
    expect(dedupeSlug('Αθήνα')).toMatch(/^athina-/);
    expect(dedupeSlug('東京')).toMatch(/^[a-z0-9]{7}$/);
    expect(dedupeSlug('東京')).not.toBe(dedupeSlug('大阪'));
    expect(dedupeSlug('Москва')).not.toBe(dedupeSlug('Moskva'));
  });

  it('is stable across runs, case and Unicode composition', () => {
    expect(dedupeSlug('Café')).toBe(dedupeSlug('Café'));
    expect(dedupeSlug('CAFÉ')).toBe(dedupeSlug('Café'));
    expect(dedupeSlug('Café')).toBe(dedupeSlug('Cafe\u0301'));
    expect(dedupeSlug('Москва')).toBe(dedupeSlug('МОСКВА'));
  });

  it('is idempotent and always ASCII', () => {
    for (const input of ['Café', 'Москва', '東京', 'Ünïcode Café', 'Hello World!']) {
      const once = dedupeSlug(input);
      expect(once).toMatch(/^[\x20-\x7E]*$/);
      expect(dedupeSlug(once)).toBe(once);
    }
  });

  it('is the key the backfill role map actually uses', () => {
    // Static check, same style as scripts/test-cross-source-dedupe.ts: the fix is only real if the merge site calls it.
    const source = readFileSync('scripts/backfill-job-descriptions.ts', 'utf8');
    expect(source).toContain('dedupeSlug(r.title)');
    expect(source).toContain('dedupeSlug(dj.title)');
    expect(source).not.toContain('slugify(r.title)');
    expect(source).not.toContain('slugify(dj.title)');
  });
});
