/**
 * The company resolve is for employer boards, not for feeds (1 Jan 2027).
 *
 * A company row is created from a board's own name, so the gate that decides whether to create one has to ask "is this
 * one employer's own board or careers page", not "is this an ATS tenant". The six generic site scrapers are the other
 * half of that population: their target is a page URL, which is why they are not ATS, but the name on the page is still
 * the employer's name.
 *
 * The negative control is the point of this file. Before the change the gate read isEmployerAtsSourceType, and on that
 * predicate every one of the six returns false - which is the branch that left 1,911 wpjobs rows with a null company_id
 * while the crawl was touching them. Asserting that the OLD predicate still says false is what keeps this change from
 * being "obviously right and never checked": if someone widens isEmployerAtsSourceType itself to make the resolve work,
 * the negative control fails, because that would also move source priority, the cross-source dedupe and board-failure
 * counting.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  EMPLOYER_ATS_SOURCE_TYPES,
  EMPLOYER_CAREERS_PAGE_SOURCE_TYPES,
  boardCompanySlug,
  isEmployerAtsSourceType,
  isEmployerBoardSourceType,
  isEmployerCareersPageSourceType,
} from '../src/lib/jobs/atsSourceTypes';

let failures = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL - ${name}`);
    console.error(`  ${(error as Error).message}`);
  }
}

const CAREERS_PAGE_TYPES = ['jsonld', 'htmllist', 'careerspage', 'embeddedjson', 'jsonapi', 'wpjobs'];
const FEED_TYPES = ['remotive', 'arbeitnow', 'remoteok', 'weworkremotely', 'jobspy', 'adzuna'];

check('every wired generic-scraper type is an employer board', () => {
  for (const type of CAREERS_PAGE_TYPES) {
    assert.equal(isEmployerCareersPageSourceType(type), true, `${type} should be a careers-page type`);
    assert.equal(isEmployerBoardSourceType(type), true, `${type} should be an employer board`);
  }
});

check('negative control: the OLD gate (ATS only) says no to every one of them', () => {
  for (const type of CAREERS_PAGE_TYPES) {
    assert.equal(
      isEmployerAtsSourceType(type),
      false,
      `${type} must still fail the ATS predicate - the resolve was fixed by asking a different question, not by ` +
        `widening this one`
    );
  }
});

check('the careers-page list is exactly the six wired types', () => {
  assert.deepEqual([...EMPLOYER_CAREERS_PAGE_SOURCE_TYPES].sort(), [...CAREERS_PAGE_TYPES].sort());
});

check('the two lists do not overlap', () => {
  const ats = new Set<string>(EMPLOYER_ATS_SOURCE_TYPES as readonly string[]);
  for (const type of EMPLOYER_CAREERS_PAGE_SOURCE_TYPES) {
    assert.equal(ats.has(type), false, `${type} must not be in both lists`);
  }
});

check('ATS boards are still employer boards', () => {
  for (const type of ['greenhouse', 'lever', 'keka', 'bamboohr', 'recruitee', 'smartrecruiters']) {
    assert.equal(isEmployerBoardSourceType(type), true, `${type} should be an employer board`);
  }
});

check('feeds are not employer boards, so the resolve never creates a company from a feed name', () => {
  for (const type of FEED_TYPES) {
    assert.equal(isEmployerBoardSourceType(type), false, `${type} must stay out of the company resolve`);
    assert.equal(isEmployerCareersPageSourceType(type), false, `${type} must not be a careers-page type`);
  }
});

check('case and padding do not change the answer', () => {
  assert.equal(isEmployerBoardSourceType(' WPJOBS '), true);
  assert.equal(isEmployerBoardSourceType('HtmlList'), true);
  assert.equal(isEmployerBoardSourceType(' Arbeitnow '), false);
});

check('an absent type is not an employer board', () => {
  assert.equal(isEmployerBoardSourceType(null), false);
  assert.equal(isEmployerBoardSourceType(undefined), false);
  assert.equal(isEmployerBoardSourceType(''), false);
});

check('a page-URL target derives the company slug from the employer name', () => {
  assert.equal(boardCompanySlug('https://www.acme.example/careers/list', 'Acme Corp'), 'acme-corp');
  assert.equal(boardCompanySlug('acme.example/jobs', 'Acme Corp'), 'acme-corp');
  // A board whose target already IS a slug keeps it, which is the ATS path and must not change.
  assert.equal(boardCompanySlug('acme', 'Acme Corp'), 'acme');
});

check('the resolve block asks the employer-board question', () => {
  const ingest = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
  assert.match(
    ingest,
    /const isEmployerBoard = isEmployerBoardSourceType\(source\.type\);\s*\n\s*if \(isEmployerBoard && hasCompaniesTable\) \{/,
    'the resolve must be gated on isEmployerBoardSourceType'
  );
  assert.doesNotMatch(
    ingest,
    /const isAts = isAtsSource\(source\.type\);\s*\n\s*if \(isAts && hasCompaniesTable\)/,
    'the old isAts gate must be gone'
  );
});

check('the cross-source dedupe still keys on the ATS predicate', () => {
  const ingest = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
  assert.match(
    ingest,
    /if \(supabase && !isDryRun && !isAtsSource\(source\.type\) && validJobs\.length > 0\) \{/,
    'the dedupe must keep dropping non-ATS jobs already covered by an ATS row; widening the resolve must not move it'
  );
});

check('the company prefetch covers careers pages too', () => {
  const ingest = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
  const prefetch = ingest.slice(ingest.indexOf('export async function prefetchCompanyState'));
  const body = prefetch.slice(0, prefetch.indexOf('\n}\n'));
  assert.match(body, /if \(!isEmployerBoardSourceType\(source\.type\)\) continue;/, 'prefetch must use the same predicate');
});

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log('\nall checks passed');
