/**
 * Seniority on the write path: 'unknown' is the absence of a level, not a level.
 *
 * Why this file exists: `jobs.seniority` carried DEFAULT 'unknown' and both write paths passed the classifier's
 * 'unknown' straight through, two of them as `j.seniority || 'unknown'`. Measured 27 Dec 2026 on a 5% sample of
 * active rows: 66.7% stored 'unknown' and 33.3% stored a real level. Every downstream count read that string as data,
 * so seniority looked like 100% coverage carrying a third real values. It is 33% coverage.
 *
 * What these cells hold down:
 *  - 'unknown', '', null and an out-of-vocabulary value all write NULL;
 *  - every real level writes itself, unchanged;
 *  - detectSeniority still answers 'unknown' for a title that states nothing - the classifier's contract is not
 *    changed here, only what the write path stores.
 *
 * Offline only: no database, no network.
 *
 * Run: npx tsx scripts/test-seniority-write.ts
 */
import { detectSeniority, seniorityForWrite } from './utils/sanitizer';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  }
}

function run() {
  // ---- 1. What is not a level is not stored ----------------------------------------------
  check("'unknown' writes NULL", seniorityForWrite('unknown') === null);
  check('an empty string writes NULL', seniorityForWrite('') === null);
  check('whitespace writes NULL', seniorityForWrite('   ') === null);
  check('null and undefined write NULL', seniorityForWrite(null) === null && seniorityForWrite(undefined) === null);
  check('an out-of-vocabulary value writes NULL rather than a new shape', seniorityForWrite('principal') === null, seniorityForWrite('principal'));
  check('case and padding do not smuggle a value through', seniorityForWrite('  Unknown ') === null);

  // ---- 2. Every real level is stored unchanged -------------------------------------------
  const levels = ['entry', 'mid', 'senior', 'staff', 'lead', 'director'] as const;
  check('every real level round-trips', levels.every((l) => seniorityForWrite(l) === l), levels.map((l) => [l, seniorityForWrite(l)]));
  check('and a padded level is normalised, not dropped', seniorityForWrite(' Senior ') === 'senior', seniorityForWrite(' Senior '));

  // ---- 3. The classifier's contract is untouched ------------------------------------------
  check("detectSeniority still answers 'unknown' for a silent title", detectSeniority('Registered Nurse') === 'unknown', detectSeniority('Registered Nurse'));
  check('and a real level for a titled one', detectSeniority('Senior Software Engineer') === 'senior', detectSeniority('Senior Software Engineer'));
  check(
    "the write path turns that 'unknown' into NULL",
    seniorityForWrite(detectSeniority('Registered Nurse')) === null
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run();
