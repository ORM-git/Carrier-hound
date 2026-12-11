/**
 * Offline test for classifying work-authorization requirements from the FULL description before truncation.
 * The stored description is capped (4,000 characters here, 1,500 for some sources), and requirement lines
 * usually sit at the bottom of a long posting - which is exactly what made the field look empty.
 * Run: npx tsx scripts/test-description-classification.ts
 */
import { classifyAndTruncateDescription, classifyDescription } from './utils/descriptionClassification';
import { cleanAndTruncateDescription } from './utils/sanitizer';

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}`); }
}

const filler = 'We build products for customers worldwide. '.repeat(500); // ~21,500 chars of HTML-free prose
const long = `${filler}<p>This role requires an active TS/SCI clearance. US citizenship is required.</p>`;
const { description, requirements } = classifyAndTruncateDescription(long, 4000);

check('stored description stays capped at the limit', (description?.length ?? 0) <= 4000);
check('stored description still ends with the truncation marker', Boolean(description?.endsWith('...')));
check('the requirement beyond the cap is still classified', requirements?.clearance.status === 'requirement_stated');
check('citizenship beyond the cap is classified too', requirements?.citizenship.status === 'requirement_stated');
check('a quote is carried so the finding is checkable', (requirements?.clearance.quotes.length ?? 0) > 0);

const short = classifyAndTruncateDescription('<b>Great role.</b> No security clearance required.', 4000);
check('short text is stored whole', short.description === 'Great role. No security clearance required.');
check('short text is classified', short.requirements?.clearance.status === 'stated_no');

check('no text means no classification', classifyDescription(null) === null);
check('blank text means no classification', classifyDescription('   ') === null);
check('the classifier never invents a requirement', classifyDescription('We are a friendly team.')?.clearance.status === null);

// The stored description must be byte-identical to the pre-change helper, or this change alters what we persist.
const samples = ['<p>Hello</p>', 'plain text', filler.slice(0, 5000), 'a'.repeat(3999), 'b'.repeat(4000), 'c'.repeat(4001)];
check('stored text is unchanged versus cleanAndTruncateDescription',
  samples.every((s) => cleanAndTruncateDescription(s, 4000) === classifyAndTruncateDescription(s, 4000).description));
check('the 1,500-character sources still cap at 1,500',
  (classifyAndTruncateDescription(filler, 1500).description?.length ?? 0) <= 1500);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
