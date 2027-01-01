#!/usr/bin/env node
/**
 * scripts/test-job-function-word-categories.mjs
 *
 * Fixtures for the word -> category table. Each title is one the production map actually carries in
 * Human Resource/Administrative/Legal, with the category the word table must produce. Run:
 *   node scripts/test-job-function-word-categories.mjs
 */
import { resolveDirectorWord, decideJobFunction, WORD_CATEGORY_VERSION, JOB_FUNCTION_RULES_VERSION, LEADERSHIP_SECTIONS, leadershipSectionFor } from "./job-function-word-categories.mjs";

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

// ---------------------------------------------------------------------------
// Defect B (24 Dec 2026): the leadership section override.
// ---------------------------------------------------------------------------
const LEADERSHIP_CASES = [
  ["director of engineering", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["vp of engineering", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["head of engineering", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["sales director", "Sales", "Sales Management", "Sales Director/VP"],
  ["hr director", "Human Resource/Administrative/Legal", "Human Resource", "Human Resource Manager/Director"],
  ["director of operations", "Production/Manufacturing", "Operations & Safety", "Operations Manager/Director"],
  ["creative director", "Creative & Design", "Art/3D/Animation", "Creative/Art Director"],
  // THE TRAP: a director title in a category with no leadership section keeps its section and stays unpilled. It must
  // never be pushed into some other category's leadership section to give it a pill.
  ["director of nursing", "Healthcare", null, null],
  ["head of marketing", "Marketing", null, null],
  ["director of marketing", "Marketing", null, null],
  // Finance holds no director pill at all, so its director titles are in the left-alone set: section unchanged.
  ["director of finance", "Finance", null, null],
  // the pill's distinctive word must appear in the title, or the row keeps its section: the Legal section sits inside
  // the HR category, so a legal director must not take the HR director pill
  ["director of legal affairs", "Human Resource/Administrative/Legal", null, null],
  // Sales holds one function, so the category is the evidence: this takes the Sales director pill rather than being
  // rejected for not repeating the word "sales".
  ["director, account management", "Sales", "Sales Management", "Sales Director/VP"],
  // short forms a real posting uses
  ["vp of eng", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["ops director", "Production/Manufacturing", "Operations & Safety", "Operations Manager/Director"],
  ["art director", "Creative & Design", "Art/3D/Animation", "Creative/Art Director"],
  ["director of people & culture", "Human Resource/Administrative/Legal", "Human Resource", "Human Resource Manager/Director"],
  // not a leadership title at all
  ["head chef", "Production/Manufacturing", null, null],
];

let failed = 0;
for (const [titleKey, category, section, pill] of LEADERSHIP_CASES) {
  const got = leadershipSectionFor(titleKey, category);
  const gotSection = got ? got.section : null;
  const gotPill = got ? got.pill : null;
  if (gotSection !== section || gotPill !== pill) {
    failed += 1;
    console.error(`FAIL leadership ${JSON.stringify(titleKey)} want ${section}/${pill} got ${gotSection}/${gotPill}`);
  }
}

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
  // seniority by domain (24 Dec 2026). The domain word decides before the function word, so a seniority title whose
  // subject is another field lands in that field. Each ordering that matters is pinned here.
  ["director of mechanical engineering", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["director of sales engineering", "Human Resource/Administrative/Legal", "Sales", null, "fix:seniority-domain"],
  ["director of manufacturing engineering", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["director of electrical engineering", "Human Resource/Administrative/Legal", "Electrical Engineering", null, "fix:seniority-domain"],
  ["director of civil engineering", "Human Resource/Administrative/Legal", "Real Estate/Architecture", "Construction", "fix:seniority-domain"],
  // A bare engineering director is Software: the broad word is the last engineering entry, below the narrow ones.
  ["director of engineering", "Human Resource/Administrative/Legal", "Software/Internet/AI", null, "fix:seniority-domain"],
  // quality sits BELOW the engineering block, so its four orderings all differ and each is pinned:
  // a bare quality director is a manufacturing role; quality ENGINEERING is software; manufacturing quality is
  // production because "manufactur" fires first; clinical quality is healthcare because "clinical" fires first.
  ["director of quality", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["director of quality engineering", "Human Resource/Administrative/Legal", "Software/Internet/AI", null, "fix:seniority-domain"],
  ["director of manufacturing quality", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["director of clinical quality", "Human Resource/Administrative/Legal", "Healthcare", null, "fix:seniority-domain"],
  // business and clinical domains above the engineering words
  ["director of nursing", "Human Resource/Administrative/Legal", "Healthcare", null, "fix:seniority-domain"],
  ["director of finance", "Human Resource/Administrative/Legal", "Finance", null, "fix:seniority-domain"],
  // the public-sector clinical rule, and the legal exclusion that makes it safe: a lawyer is not a clinician
  ["licensed clinical social worker (lcsw)", "Public Sector and Government", "Healthcare", "Clinical & Regulatory", "fix:public-sector-clinical"],
  ["senior counsel, u.s. policy legal", "Public Sector and Government", "Public Sector and Government", null, "unchanged"],
  ["counsel, government contracts & compliance", "Public Sector and Government", "Public Sector and Government", null, "unchanged"],
  // THREE FIXTURES MOVED ON 24 DEC 2026, and here is why rather than only what:
  //
  // `director of sales` and `director of strategy` keep their destination - Sales and Consulting - and change only the
  // rule id, because the domain rule now fires before the function-word rule. The rule that decides them is the same
  // decision as before; the name of the rule that made it moved.
  //
  // `director of quality` CHANGED DESTINATION: it was pinned to null with the rule `fix:seniority-no-function-word`,
  // whose name was the reason - "quality" was not treated as a function word, so the title stayed blank. The decision
  // is now that a bare quality director is a manufacturing role, so the pin is Production/Manufacturing. The rule name
  // changes with it. This was decided, not overlooked: the entry that decides it sits BELOW the engineering block so
  // that a quality ENGINEERING director stays Software.
  ["director of sales", "Human Resource/Administrative/Legal", "Sales", null, "fix:seniority-domain"],
  ["director of strategy", "Human Resource/Administrative/Legal", "Consulting", null, "fix:seniority-domain"],
  ["director of operations", "Human Resource/Administrative/Legal", "Human Resource/Administrative/Legal", null, "names-nothing:seniority"],
  // design and creative are not Product, which is where the domain rule sent them until 1 Jan 2027
  ["creative director", "Human Resource/Administrative/Legal", "Creative & Design", null, "fix:seniority-domain"],
  ["design director", "Human Resource/Administrative/Legal", "Creative & Design", null, "fix:seniority-domain"],
  ["product director", "Human Resource/Administrative/Legal", "Product", null, "fix:seniority-domain"],
  ["technical director fire protection", "Human Resource/Administrative/Legal", "Real Estate/Architecture", "Construction", "fix:seniority-domain"],
  ["director of mechanical engineering", "Human Resource/Administrative/Legal", "Production/Manufacturing", null, "fix:seniority-domain"],
  ["electrical director", "Human Resource/Administrative/Legal", "Electrical Engineering", null, "fix:seniority-domain"],
  ["hr director", "Human Resource/Administrative/Legal", "Human Resource/Administrative/Legal", null, "unchanged"],
  // a bare engineer names nothing: it is counted, and it stays where it is (row 367)
  ["senior engineer", "Software/Internet/AI", "Software/Internet/AI", null, "names-nothing:engineer"],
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
