/**
 * The ingest drops employers' own test postings and nothing else.
 *
 * 22 active rows in the public index were test entries an employer left on its board: 19 titles starting
 * "Test Job" ("Test Job - Do Not Delete", "Test Job 08.10.2026 A", "Test Job (Copy)"), 3 with a whole word
 * "Dummy", 1 saying "do not delete". They are real board entries, so the ingest picked them up, and a reader
 * searching could land on them.
 *
 * Both directions are pinned here, because the failure this guard could cause is worse than the clutter it
 * removes: a title rule that catches "Test Engineer" or "QA Tester" deletes real jobs, and this corpus has
 * 5,701 active rows with "test" in the title.
 *
 * Run: npx tsx scripts/test-test-posting-title.ts
 */
import assert from 'assert';
import { isTestPostingTitle } from '../src/lib/ingest/testPostingTitle';

let checks = 0;
function check(cond: boolean, label: string) {
  checks++;
  assert.ok(cond, label);
  console.log(`PASS ${label}`);
}

// Drops: the rows that were actually in the index.
for (const title of [
  'Test Job',
  'Test Job - Do Not Delete',
  'Test Job 08.10.2026 A',
  'Test Job (Copy)',
  'test job',
  'TEST JOB 3',
  'Associate Process Manager - Dummy',
  'Data Referral- Dummy ID',
  'DUMMY',
  'Engineer (Do Not Delete)',
  'do not delete',
]) {
  check(isTestPostingTitle(title), `drops ${JSON.stringify(title)}`);
}

// Survives: real jobs, including the copywriting titles that a "(copy)" rule would have deleted. "Dummy Variable
// Analyst" is deliberately NOT here: the whole-word rule catches it, which is the cost of the narrow pattern and
// was accepted when the rule was scoped.
for (const title of [
  'Test Engineer',
  'QA Tester',
  'Automation Test Lead',
  'Test Automation Engineer',
  'Software Test Engineer II',
  'Associate Creative Director (Copy)',
  'Creative Director, Brand (Copy)',
  'Cookie Delivery Driver (copy)',
  'Test Kitchen Chef',
  'Jobsite Coordinator',
  'Data Engineer',
]) {
  check(!isTestPostingTitle(title), `keeps ${JSON.stringify(title)}`);
}

// Empty and missing titles are not this rule's business: isValidJob already rejects them, and answering true
// here would let a null title be counted as a test posting in any future caller that reads this alone.
check(!isTestPostingTitle(''), 'an empty title is not a test posting');
check(!isTestPostingTitle(null), 'a null title is not a test posting');
check(!isTestPostingTitle(undefined), 'a missing title is not a test posting');

console.log(`\ntest-posting title: ${checks} checks passed`);
