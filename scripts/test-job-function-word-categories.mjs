#!/usr/bin/env node
/**
 * scripts/test-job-function-word-categories.mjs
 *
 * Fixtures for the word -> category table. Each title is one the production map actually carries in
 * Human Resource/Administrative/Legal, with the category the word table must produce. Run:
 *   node scripts/test-job-function-word-categories.mjs
 */
import { resolveDirectorWord, WORD_CATEGORY_VERSION } from "./job-function-word-categories.mjs";

/** [titleKey, expected category] */
const CASES = [
  // a function word decides
  ["account director", "Sales"],
  ["director of sales", "Sales"],
  ["client director, emea", "Sales"],
  ["business development director", "Sales"],
  ["director of finance", "Finance"],
  ["finance director", "Finance"],
  ["director of fp&a", "Finance"],
  ["tax director", "Accounting"],
  ["medical director", "Healthcare"],
  ["clinical director", "Healthcare"],
  ["director of nursing", "Healthcare"],
  ["director of engineering", "Software/Internet/AI"],
  ["data director", "Software/Internet/AI"],
  ["security director", "Software/Internet/AI"],
  ["director of it", "Software/Internet/AI"],
  ["marketing director", "Marketing"],
  ["director of communications", "Marketing"],
  ["product director", "Product"],
  ["design director", "Creative & Design"],
  ["strategy director", "Consulting"],
  ["director of education", "Education and Training"],
  ["center director", "Education and Training"],
  ["compliance director", "Legal Services"],
  ["legal director", "Legal Services"],
  ["hr director", "Human Resource/Administrative/Legal"],
  ["director of people", "Human Resource/Administrative/Legal"],
  ["talent director", "Human Resource/Administrative/Legal"],
  ["customer success director", "Customer Service"],
  ["director of government affairs", "Public Sector and Government"],
  ["director of energy", "Energy/Environmental"],
  ["electrical director", "Electrical Engineering"],
  ["construction director", "Real Estate/Architecture"],
  // a split function keeps no category
  ["director of operations", null],
  ["operations director", null],
  ["program director", null],
  ["project director", null],
  ["quality director", null],
  ["strategic director", null],
  // no function word at all
  ["director", null],
  ["managing director", null],
  ["regional director", null],
  ["associate director", null],
];

let failed = 0;
for (const [titleKey, expected] of CASES) {
  const got = resolveDirectorWord(titleKey);
  if (got.category !== expected) {
    failed += 1;
    console.error(`FAIL ${JSON.stringify(titleKey)} want ${expected} got ${got.category} (word=${got.word})`);
  }
}
console.log(`${WORD_CATEGORY_VERSION}: ${CASES.length - failed}/${CASES.length} fixtures pass`);
if (failed) process.exit(1);
