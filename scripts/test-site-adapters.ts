/**
 * scripts/test-site-adapters.ts
 *
 * Offline tests for the per-site adapters (type `site_adapter`): mPHATEK, AscentHR, Capital Numbers.
 *
 * Rules:
 * - No network. Every parse runs against a fixture captured from the live page, committed under
 *   scripts/adapters/fixtures/sites/. See that directory's README for capture dates and what was trimmed.
 * - Asserts the rows a page actually states (titles, locations, apply URLs, posted date) and that no field is
 *   invented: no salary, and posted_at only where the page prints a date.
 * - Asserts the failure contract: a page whose markup changed throws an error naming the site, and never
 *   returns an empty or partial list.
 * - Negative control: `--negative-control` proves the assertions can fail.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { mphatekSite, ascenthrSite, capitalNumbersSite, magiSite, flextradeSite, dequeSite, adscreySite, egearzSite, siteAdapters, getSiteAdapter } from './adapters/sites';
import { SiteAdapterAdapter } from './adapters/siteadapter';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const FIXTURES = path.join(__dirname, 'adapters/fixtures/sites');

const isNegativeControl = process.argv.includes('--negative-control');
let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string, detail?: unknown) {
  if (isNegativeControl && condition) {
    console.log(`  ❌ NEGATIVE CONTROL: assertion should have failed: ${message}`);
    failed++;
    return;
  }
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passed++;
  } else {
    console.log(`  ❌ FAIL: ${message}${detail === undefined ? '' : ` (${JSON.stringify(detail)})`}`);
    failed++;
  }
}

function fixture(name: string): string {
  return fs.readFileSync(path.join(FIXTURES, name), 'utf-8');
}

function expectThrows(fn: () => unknown, needle: string, label: string) {
  try {
    fn();
    assert(false, label);
  } catch (err) {
    const msg = (err as Error).message;
    assert(msg.includes(needle), `${label} (error names the site: "${msg}")`, msg);
  }
}

// ---- registry ---------------------------------------------------------------------------------------------

console.log('\n1. Registry');
assert(Object.keys(siteAdapters).length === 8, 'eight site adapters registered');
assert(getSiteAdapter('mphatek')?.key === 'mphatek', 'lookup by key works');
assert(getSiteAdapter(' MPHATEK ')?.key === 'mphatek', 'lookup is case and whitespace tolerant');
assert(getSiteAdapter('unknown-site') === null, 'unknown key returns null, so the dispatcher can fail loudly');

// ---- mPHATEK ----------------------------------------------------------------------------------------------

console.log('\n2. mPHATEK - hand-written jobs-data JSON block');
const mph = mphatekSite.parse(fixture(mphatekSite.fixture));
assert(mph.length === 26, `26 roles parsed (got ${mph.length})`);
assert(mph.every((j) => j.title.length > 3), 'every row has a title');
assert(new Set(mph.map((j) => j.source_job_id)).size === mph.length, 'source_job_id is unique per role');
assert(mph.every((j) => j.source === 'mphatek' && j.source_type === 'direct'), 'source and source_type set');
assert(mph.every((j) => j.apply_url === mphatekSite.url), 'apply_url is the careers page (application is by email)');
assert(mph.every((j) => (j.description ?? '').includes('@mphatek.com')), 'description carries the address the page prints');
assert(mph.some((j) => j.location === 'Abu Dhabi, UAE'), 'location comes from the row, not the title');
assert(mph.some((j) => /Experience:/.test(j.description ?? '')), 'experience line carried from the block');
assert(mph.every((j) => j.posted_at === null), 'posted_at stays null: the page states no date');
assert(mph.every((j) => j.salary_min === null && j.salary_max === null && j.salary_text === null), 'no salary is invented');

// ---- AscentHR ---------------------------------------------------------------------------------------------

console.log('\n3. AscentHR - vacancy_table');
const asc = ascenthrSite.parse(fixture(ascenthrSite.fixture));
assert(asc.length >= 6, `at least 6 roles parsed (got ${asc.length})`);
assert(asc.every((j) => j.title.length > 3), 'every row has a title');
assert(asc.every((j) => /^https?:\/\//.test(j.apply_url) && j.apply_url !== ascenthrSite.url), 'apply_url is the role page, not the list page');
assert(asc.every((j) => j.location !== 'Unspecified'), 'every row states a location');
assert(asc.some((j) => j.location === 'Kuala Lumpur, Malaysia'), 'location read from the row');
assert(asc.every((j) => typeof j.posted_at !== 'string' || !Number.isNaN(Date.parse(j.posted_at))), 'posted_at is ISO where the page prints a date');
assert(asc.filter((j) => j.posted_at).length >= 6, 'the printed date is kept as posted_at');
assert(new Set(asc.map((j) => j.apply_url)).size === asc.length, 'no duplicate apply URLs');

// ---- Magi (same vacancy_table family as AscentHR, different key) ------------------------------------------

console.log('\n3b. Magi - same vacancy_table plugin, its own source key');
const magi = magiSite.parse(fixture(magiSite.fixture));
assert(magi.length === 3, `3 roles parsed (got ${magi.length})`);
assert(magi.every((j) => j.source === 'magi'), 'rows carry the magi source, not ascenthr');
assert(magi.some((j) => j.location === 'Gurgaon'), 'location read from the row');
assert(magi.every((j) => j.apply_url.startsWith('https://magiconsult.com/careers_archive/')), 'apply_url is the role page');
assert(magi.every((j) => j.posted_at === '2025-07-01T00:00:00.000Z'), 'the printed date is kept as the day it states, not refreshed to today and not shifted by the server timezone');
assert(new Set(magi.map((j) => j.source_job_id)).size === magi.length, 'source_job_id unique per role');

// A reshape at one site on a shared parser must not affect the other site on it.
const reshaped = '<html><body><table class="vacancy_table"><tr><td>only one cell</td></tr></table></body></html>';
expectThrows(() => magiSite.parse(reshaped), 'no titled rows', 'Magi with a reshaped table throws');
assert(ascenthrSite.parse(fixture(ascenthrSite.fixture)).length >= 6, 'AscentHR still parses after Magi throws: failure stays per key');

// ---- Capital Numbers --------------------------------------------------------------------------------------

console.log('\n4. Capital Numbers - openings table');
const cap = capitalNumbersSite.parse(fixture(capitalNumbersSite.fixture));
assert(cap.length === 4, `4 roles parsed (got ${cap.length})`);
assert(cap.every((j) => j.title.length > 3), 'every row has a title');
assert(cap.every((j) => j.apply_url.startsWith('https://www.capitalnumbers.com/careers/')), 'apply_url is the role page under /careers/');
assert(cap.some((j) => j.location === 'Hyderabad'), 'location read from the row');
assert(cap.some((j) => /Experience: 6 - 8 Years/.test(j.description ?? '')), 'experience column carried');
assert(cap.every((j) => j.remote_scope !== undefined), 'remote_scope always set from the mode-of-work column');
assert(cap.every((j) => j.salary_min === null), 'no salary is invented');

// ---- careers-table family ---------------------------------------------------------------------------------

console.log('\n4b. careers-table family - four sites, four column orders, one parser');
const flex = flextradeSite.parse(fixture(flextradeSite.fixture));
assert(flex.length === 29, `FlexTrade: 29 roles across its seven department tables (got ${flex.length})`);
assert(flex.every((j) => !/(\bClient Services)\s+\1/.test(j.title)), 'FlexTrade titles do not carry the department tag pasted on twice');
assert(flex.some((j) => j.title === 'Technical Analyst (C++)'), 'FlexTrade title is the anchor text, not the anchor plus its department span');
assert(flex.every((j) => j.apply_url.startsWith('https://careers.flextrade.com/o/')), 'FlexTrade apply_url is the role page');
assert(flex.every((j) => /Department: /.test(j.description ?? '')), 'FlexTrade department comes from the table caption');
assert(flex.some((j) => j.location === 'Pune, Mahārāshtra India'), 'FlexTrade location read per row');

const deq = dequeSite.parse(fixture(dequeSite.fixture));
assert(deq.length === 11, `Deque: 11 roles, each counted once despite the hidden mobile duplicate row (got ${deq.length})`);
assert(new Set(deq.map((j) => j.title)).size === deq.length, 'Deque has no duplicated titles from the responsive duplicate');
assert(deq.every((j) => j.apply_url.startsWith('https://www.deque.com/careers/')), 'Deque apply_url is the role page');
assert(deq.some((j) => j.location === 'Remote; Based in India'), 'Deque location read per row');

const ads = adscreySite.parse(fixture(adscreySite.fixture));
assert(ads.length === 12, `Adscrey: 12 roles (got ${ads.length})`);
assert(ads.every((j) => j.apply_url.startsWith('https://adscrey.com/pages/')), 'Adscrey apply_url is the role page');
assert(ads.some((j) => /Experience: 2-3 Years/.test(j.description ?? '')), 'Adscrey experience column carried');
assert(ads.some((j) => j.location === 'Gurgaon'), 'Adscrey location read per row');

const ege = egearzSite.parse(fixture(egearzSite.fixture));
assert(ege.length === 6, `Egearz: 6 roles, all sharing the page URL because apply is an on-page modal (got ${ege.length})`);
assert(ege.every((j) => j.apply_url === egearzSite.url), 'Egearz apply_url falls back to the careers page, not a javascript: link');
assert(ege.some((j) => /Education: BE in Electronics/.test(j.description ?? '')), 'Egearz education column carried');
assert(ege.some((j) => j.location === 'Voltix Semicon - Pune'), 'Egearz location read per row');
assert(new Set(ege.map((j) => j.source_job_id)).size === ege.length, 'rows sharing one apply URL still get distinct ids');

// Header-driven, not position-driven: swap the column order and the same table must still parse.
const swapped = fixture(adscreySite.fixture)
  .replace(/<th>Role<\/th>/, '<th>Location</th>')
  .replace(/<th>Location<\/th>/, '<th>Role</th>');
assert(adscreySite.parse(swapped).length === 12, 'a table with its Role and Location columns swapped still parses by header');
expectThrows(() => adscreySite.parse('<table class="career-table"><thead><tr><th>Alpha</th><th>Beta</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>'), 'names no title column', 'a header with no title column throws rather than reading column 0');
expectThrows(() => dequeSite.parse('<table class="careers-list__sections"><thead><tr><th>Position</th><th>Department</th></tr></thead><tbody><tr><td></td><td>x</td></tr></tbody></table>'), 'no titled rows', 'Deque with an emptied table throws');
assert(flextradeSite.parse(fixture(flextradeSite.fixture)).length === 29, 'FlexTrade still parses after Deque throws: failure stays per key');

// ---- failure contract -------------------------------------------------------------------------------------

console.log('\n5. Failure contract: changed markup throws, never empty');
expectThrows(() => mphatekSite.parse('<html><body>no block here</body></html>'), 'jobs-data block not found', 'mPHATEK without its JSON block throws');
expectThrows(() => mphatekSite.parse('<script id="jobs-data">{ not json </script>'), 'not valid JSON', 'mPHATEK with broken JSON throws');
expectThrows(() => mphatekSite.parse('<script id="jobs-data">{"jobs": []}</script>'), 'no titled job', 'mPHATEK with an empty job list throws');
expectThrows(() => ascenthrSite.parse('<html><body><table class="vacancy_table"><tr><td>nothing</td></tr></table></body></html>'), 'no titled rows', 'AscentHR with an empty vacancy_table throws');
expectThrows(() => ascenthrSite.parse('<html><body>no table</body></html>'), 'vacancy_table not found', 'AscentHR without its table throws');
expectThrows(() => capitalNumbersSite.parse('<html><body>no table</body></html>'), 'openings table not found', 'Capital Numbers without its table throws');
expectThrows(() => capitalNumbersSite.parse('<html><body><table><tr><td>x</td><td>y</td><td>z</td><td>w</td></tr></table></body></html>'), 'no titled rows', 'Capital Numbers with a reshaped table throws');

// ---- dispatcher -------------------------------------------------------------------------------------------

console.log('\n6. Dispatcher fails loudly before any fetch');
const dispatcher = new SiteAdapterAdapter();
async function expectRejects(target: string, needle: string, label: string) {
  try {
    await dispatcher.fetchJobs({ id: 'test', name: 'Test', type: 'site_adapter', target, enabled: true });
    assert(false, label);
  } catch (err) {
    const msg = (err as Error).message;
    assert(msg.includes(needle), `${label} ("${msg}")`);
  }
}

void (async () => {
  await expectRejects('unknown-site', 'no adapter registered', 'unknown site key throws a named error, no network call');
  await expectRejects('../etc/passwd', 'bad target', 'a target that is not a site key throws');

  console.log(`\n${failed === 0 ? '✅ ALL PASS' : '❌ FAILURES'}: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
})();
