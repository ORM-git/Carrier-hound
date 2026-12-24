#!/usr/bin/env node
/**
 * scripts/test-job-function-word-categories.mjs
 *
 * Fixtures for the word -> category table. Each title is one the production map actually carries in
 * Human Resource/Administrative/Legal, with the category the word table must produce. Run:
 *   node scripts/test-job-function-word-categories.mjs
 */
import { resolveDirectorWord, decideJobFunction, WORD_CATEGORY_VERSION, JOB_FUNCTION_RULES_VERSION } from "./job-function-word-categories.mjs";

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

// ----------------------------------------------------------------------------
// The 24 Dec 2026 rule set: one cell per rule, each carrying the title that proved it.
// ----------------------------------------------------------------------------

/** [title, was, want, wantSection, rule] */
const RULE_CASES = [
  // collision rules
  ["data warehouse and etl developer", "Logistics/Supply Chain", "Software/Internet/AI", "Data & Analytics", "fix:data-warehouse"],
  ["wellness sales consultant", "Consulting", "Sales", null, "fix:consultant-sales"],
  ["heavy equipment field technician (mechanic)", "Real Estate/Architecture", "Production/Manufacturing", null, "fix:trades-out-of-realestate"],
  ["registered nurses - ai training", "Software/Internet/AI", "Healthcare", null, "fix:health-out-of-software"],
  ["legal professionals - ai training", "Software/Internet/AI", "Legal Services", null, "fix:legal-out-of-software"],
  ["physics teacher", "Software/Internet/AI", "Education and Training", null, "fix:education-out-of-software"],
  ["mechanical engineering intern", "Software/Internet/AI", "Production/Manufacturing", null, "fix:production-engineering"],
  ["systems engineering intern - mems", "Software/Internet/AI", "Electrical Engineering", null, "fix:electrical-engineering"],
  ["civil engineering internship- site design", "Software/Internet/AI", "Real Estate/Architecture", "Construction", "fix:civil-engineering"],
  ["ai business strategy associate", "Software/Internet/AI", "Consulting", null, "fix:business-strategy-out-of-software"],
  // the word "sales" inside "salesforce" must not decide Sales
  ["salesforce lead consultant", "Consulting", "Consulting", null, "unchanged"],
  // a mechanical title carrying "electrical" stays mechanical
  ["mechanical technician - hardware engineering", "Software/Internet/AI", "Production/Manufacturing", null, "fix:production-engineering"],
  // seniority
  ["director of sales", "Human Resource/Administrative/Legal", "Sales", null, "fix:seniority-function-word"],
  ["director of strategy", "Human Resource/Administrative/Legal", "Consulting", null, "fix:seniority-function-word"],
  ["director of operations", "Human Resource/Administrative/Legal", null, null, "fix:seniority-no-function-word"],
  ["director of quality", "Human Resource/Administrative/Legal", null, null, "fix:seniority-no-function-word"],
  ["technical director fire protection", "Human Resource/Administrative/Legal", "Real Estate/Architecture", "Construction", "fix:seniority-domain"],
  ["director of mechanical engineering", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["electrical director", "Human Resource/Administrative/Legal", "Electrical Engineering", null, "fix:seniority-domain"],
  ["hr director", "Human Resource/Administrative/Legal", "Human Resource/Administrative/Legal", null, "unchanged"],
  // the old software default
  ["senior engineer", "Software/Internet/AI", null, null, "fix:bare-engineer"],
  ["software engineer", "Software/Internet/AI", "Software/Internet/AI", null, "unchanged"],
  ["senior software engineers", "Software/Internet/AI", "Software/Internet/AI", null, "unchanged"],
  // coverage, only where nothing is there to correct
  ["psychiatrist (md)", null, "Healthcare", null, "cover:psychiatry"],
  ["part-time nurse", null, "Healthcare", null, "cover:nursing"],
  ["psychotherapist", null, "Healthcare", null, "cover:clinical"],
  ["openstack engineer", null, "Software/Internet/AI", null, "cover:tech-vocabulary"],
  ["talent acquisition partner", null, "Human Resource/Administrative/Legal", null, "cover:hr"],
  ["sales representative", null, "Sales", null, "cover:sales"],
  ["supply chain analyst", null, "Logistics/Supply Chain", null, "cover:logistics"],
  ["application developer", null, "Software/Internet/AI", null, "cover:software"],
  ["accountant", null, "Accounting", null, "cover:accounting"],
  ["paralegal virtual assistant", null, "Legal Services", null, "cover:legal"],
  ["math teacher", null, "Education and Training", null, "cover:education"],
  ["production operator - days", null, "Production/Manufacturing", null, "cover:production"],
  ["field marketing manager", null, "Marketing", null, "cover:marketing"],
  ["customer service representative", null, "Customer Service", null, "cover:customer-service"],
  ["senior fp&a analyst", null, "Finance", null, "cover:finance"],
  ["it field technician", null, "Software/Internet/AI", null, "cover:it-technician"],
  ["apartment maintenance technician", null, "Production/Manufacturing", null, "cover:maintenance-technician"],
  // a coverage rule must not reach past its exclusions
  ["now hiring hosts, cashiers & dishwashers", null, null, null, "unchanged"],
  ["rooms quality inspector - housekeeping", null, null, null, "unchanged"],
  ["massage therapist", null, null, null, "unchanged"],
  // a rule never fires outside the category it names
  ["data warehouse and etl developer", "Software/Internet/AI", "Software/Internet/AI", null, "unchanged"],
];

let ruleFailed = 0;
for (const [title, was, want, wantSection, wantRule] of RULE_CASES) {
  const got = decideJobFunction(title, was);
  const sectionOk = wantSection === undefined || got.section === wantSection;
  if (got.category !== want || !sectionOk || got.rule !== wantRule) {
    ruleFailed += 1;
    console.error(
      `FAIL ${JSON.stringify(title)} (was ${was}) want ${want}/${wantSection ?? "-"}/${wantRule} ` +
        `got ${got.category}/${got.section ?? "-"}/${got.rule}`,
    );
  }
}
console.log(`rules ${JOB_FUNCTION_RULES_VERSION}: ${RULE_CASES.length - ruleFailed}/${RULE_CASES.length} fixtures pass`);
if (ruleFailed) process.exit(1);
