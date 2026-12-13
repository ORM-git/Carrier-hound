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
