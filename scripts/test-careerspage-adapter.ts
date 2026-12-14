/**
 * Offline test for the custom-careers-page adapter. Fixtures are REAL markup captured 13 Dec 2026:
 *   tests/fixtures/careerspage-revivalpixel-positions.html - https://www.revivalpixel.com/career/ (shape A)
 *   tests/fixtures/careerspage-zionstar-rolelinks.html     - https://zionstar.in/careers (shape B, roles inside <nav>)
 * Only the HTTP call is mocked; the parsers run on the recorded pages. Run: npx tsx scripts/test-careerspage-adapter.ts
 */
import assert from 'assert';
import { readFileSync } from 'fs';
import path from 'path';
import {
  locationOrDefault,
  extractSinglePageRows,
  extractApplyNote,
  trimLeadingTitle,
  CareersPageAdapter,
} from './adapters/careerspage';

const fixture = (name: string) => readFileSync(path.join(__dirname, '..', 'tests', 'fixtures', name), 'utf8');

// --- shape A: one page, titles as text -------------------------------------------------------------
const pageA = fixture('careerspage-revivalpixel-positions.html');
const rowsA = extractSinglePageRows(pageA, 'https://www.revivalpixel.com/career/');
const titlesA = rowsA.map((r) => r.title);
assert.deepStrictEqual(
  titlesA,
  ['Lead Generation Executive', 'Junior CMS Developer', 'SEO Executive', 'Graphic Designer', 'Business Development Executive', 'UX/UI Designer'],
  JSON.stringify(titlesA),
);
// The page prints location, type and experience beside each role; all three are read, none invented.
assert.strictEqual(rowsA[0].location, 'Ahmedabad');
assert.strictEqual(rowsA[0].jobType, 'Full-time');
assert.strictEqual(rowsA[0].experience, 'Fresher');
// The benefits and values headings that sit before "Available Positions" are not roles.
assert(!titlesA.some((t) => /creative freedom|professional growth|our values|how we hire/i.test(t)), 'section furniture excluded');
// A shape-A row applies on the careers page itself.
assert(rowsA.every((r) => r.url === 'https://www.revivalpixel.com/career/'));

// A page with no role section yields nothing rather than guessing.
assert.deepStrictEqual(extractSinglePageRows('<html><body><h2>About us</h2><h3>Our story</h3></body></html>', 'https://x.example/careers'), []);

// --- apply note: only an explicit "send your resume to x@y" ----------------------------------------
assert.strictEqual(extractApplyNote('<p>Send your resume to hr@acme.example</p>'), 'Send your resume to hr@acme.example');
assert.strictEqual(extractApplyNote('<footer>contact@acme.example</footer>'), undefined, 'a footer inbox is not an application channel');
assert.strictEqual(extractApplyNote('<script>var e="hr@acme.example"</script>'), undefined, 'script text is not page text');

// --- shape B: a list of per-role links, here inside <nav> -------------------------------------------
const pageB = fixture('careerspage-zionstar-rolelinks.html');
// extractSinglePageRows must find nothing here: the roles are links, not headings.
assert.deepStrictEqual(extractSinglePageRows(pageB, 'https://zionstar.in/careers'), []);

// --- detail page text: the title is not the description --------------------------------------------
assert.strictEqual(trimLeadingTitle('Software Developer — Careers — ZionStar Ed-Tech\n\nBuild things.', 'Software Developer'), 'Build things.');
assert.strictEqual(trimLeadingTitle('Senior Engineer\nWe need a backend engineer.', 'Senior Engineer'), 'We need a backend engineer.');

// --- registration: the type is wired into the registry ----------------------------------------------
const { getAdapter } = require('./adapters/index');
assert.strictEqual(getAdapter('careerspage' as any)?.type, 'careerspage', 'careerspage is registered');
assert(CareersPageAdapter, 'adapter class exported');


// --- country-level default: India when the page prints no place, never a city -----------------------
assert.strictEqual(locationOrDefault('Ahmedabad'), 'Ahmedabad', 'a page that names a city keeps the city');
assert.strictEqual(locationOrDefault(undefined), 'India', 'a page that names no place gets the country, not a city');
assert.strictEqual(locationOrDefault(''), 'India');

console.log('careerspage adapter test: all passed');

// --- the role-noun gate: a level suffix or a qualifier must not hide a role --------------------------
// The gate reads the last word of a heading, so before this it dropped "Junior CMS Developer II",
// "SEO Executive (Remote)" and "Graphic Designer 2" while keeping "Senior UX/UI Designer". That is
// backwards for an adapter whose job is finding roles, so trailing level tokens and qualifiers are
// skipped before the noun is tested. The reverse cases are here because a gate that stops dropping
// anything is not a fix.
const withTitle = (from: string, to: string) => pageA.replace(from, to);
const kept = (html: string, title: string) =>
  extractSinglePageRows(html, 'https://www.revivalpixel.com/career/').some((r) => r.title === title);

assert(kept(withTitle('Junior CMS Developer', 'Junior CMS Developer II'), 'Junior CMS Developer II'),
  'a trailing roman numeral does not hide a role');
assert(kept(withTitle('SEO Executive', 'SEO Executive (Remote)'), 'SEO Executive (Remote)'),
  'a trailing parenthetical does not hide a role');
assert(kept(withTitle('Graphic Designer', 'Graphic Designer 2'), 'Graphic Designer 2'),
  'a trailing digit does not hide a role');
assert(kept(withTitle('UX/UI Designer', 'Senior UX/UI Designer'), 'Senior UX/UI Designer'),
  'a leading qualifier still keeps the role');

// The two titles the NO-GO named, asserted as themselves rather than only through a neighbour: a level numeral
// after a bare role noun, and a work-model parenthetical after one.
assert(kept(withTitle('Junior CMS Developer', 'Engineer II'), 'Engineer II'),
  '"Engineer II" belongs: the numeral is a level, not the occupation');
assert(kept(withTitle('Junior CMS Developer', 'Developer (Remote)'), 'Developer (Remote)'),
  '"Developer (Remote)" belongs: the parenthetical is a work model, not the occupation');

// The reverse: these must still be dropped, or the gate has stopped doing its job.
assert(!kept(withTitle('Junior CMS Developer', 'Executive Lead Generation'), 'Executive Lead Generation'),
  'a heading that does not end in a role noun is still dropped');
assert(!kept(withTitle('Junior CMS Developer', 'Remote'), 'Remote'),
  'a heading that is nothing but a qualifier is not a role');
// Named gap, not a defect introduced here: a prose line that happens to end in a role noun ("We are
// hiring a Graphic Designer") passes this gate, because SENTENCE_RE does not match it and the noun is
// a role noun. That was true before this change and is unchanged by it; it needs a sentence rule, not
// a suffix rule, and it is recorded in the PR rather than asserted as if it worked.
