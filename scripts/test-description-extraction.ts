/**
 * A requirement listed past the 4,000-character storage cap must still reach the score's inputs.
 *
 * The cap is applied by every adapter before the row is written, so today the skills and the stated years are derived
 * from a body that has already been cut. Measured 22 Dec 2026: 48.6% of job_descriptions rows sit exactly at the cap
 * (~345,000 active rows), and on 37 live postings at the cap the full text is p50 3,846, p90 9,761, max 29,429 - and
 * 8-18% of the truncated rows name a technology only past character 4,000, which is where the qualifications block
 * usually sits.
 *
 * The fix bounds what we STORE, not what we READ: `description` stays capped, `descriptionFull` carries the cleaned
 * body at extraction length, and only the derivation reads it. The cells below hold both halves of that promise at once,
 * so neither the stored cap nor the extraction reach can move without a cell saying so.
 *
 * Run: npx tsx scripts/test-description-extraction.ts
 */
import assert from 'assert';
import {
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  DESCRIPTION_STORE_CHARS,
  DESCRIPTION_EXTRACT_MAX_CHARS,
} from './utils/sanitizer';

// Cell 1 - the whole point: the requirement is past the storage cap, so the stored body cannot contain it and the
// extraction body must.
const filler = 'We offer a competitive package, a friendly team and a calm office. '.repeat(260); // ~17k chars: past the 16,000 store cap, inside the 20,000 read bound
const posting = `<div><h2>About us</h2><p>${filler}</p><h2>Requirements</h2><p>You will work with <strong>Kubernetes</strong> and Terraform every day.</p></div>`;

const stored = cleanAndTruncateDescription(posting, DESCRIPTION_STORE_CHARS);
const full = cleanDescriptionForExtraction(posting);

assert.ok(filler.length > DESCRIPTION_STORE_CHARS, 'the filler alone is past the storage cap');
assert.ok(filler.length + 200 < DESCRIPTION_EXTRACT_MAX_CHARS, 'and the requirement sits inside the extraction bound');
assert.ok(stored !== null, 'the stored body exists');
assert.ok(full !== null, 'the extraction body exists');
assert.ok((stored as string).length <= DESCRIPTION_STORE_CHARS, `stored body stays inside the cap (${(stored as string).length})`);
assert.strictEqual((stored as string).includes('Kubernetes'), false, 'the stored body does not reach the requirement');
assert.ok((full as string).length > DESCRIPTION_STORE_CHARS, 'the extraction body is longer than the stored cap');
assert.ok((full as string).includes('Kubernetes'), 'the extraction body carries the requirement');
assert.ok((full as string).includes('Terraform'), 'the extraction body carries the second requirement');

// Cell 2 - a posting shorter than the cap must come out identical either way: the change may not alter what a short
// body looks like, or every existing row's derivation would shift.
const short = '<p>We need <strong>Python</strong> and SQL.</p>';
assert.strictEqual(cleanDescriptionForExtraction(short), cleanAndTruncateDescription(short, DESCRIPTION_STORE_CHARS), 'a short posting is the same text both ways');

// Cell 3 - the ordinary refusals still hold.
assert.strictEqual(cleanDescriptionForExtraction(null), null, 'null is not a body');
assert.strictEqual(cleanDescriptionForExtraction('   '), null, 'whitespace is not a body');
assert.strictEqual(cleanDescriptionForExtraction(''), null, 'an empty string is not a body');

// Cell 4 - the extraction bound holds and never cuts between the halves of a surrogate pair. A lone surrogate is what
// made Postgres refuse a whole batch on 22 Dec (see test-description-truncation.ts), and a larger bound must not
// reintroduce it at its own edge.
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const emoji = '\u{1F680}'.repeat(DESCRIPTION_EXTRACT_MAX_CHARS); // 2x the cap in UTF-16 units
const cut = cleanDescriptionForExtraction(emoji) as string;
assert.ok(cut.length <= DESCRIPTION_EXTRACT_MAX_CHARS, `extraction body stops at its bound (${cut.length})`);
assert.strictEqual(LONE.test(cut), false, 'no lone surrogate at the extraction bound');

let checked = 0;
for (let offset = DESCRIPTION_EXTRACT_MAX_CHARS - 6; offset <= DESCRIPTION_EXTRACT_MAX_CHARS; offset++) {
  const body = 'a'.repeat(offset) + '\u{1F600}' + 'b'.repeat(50);
  const out = cleanDescriptionForExtraction(body) as string;
  assert.strictEqual(LONE.test(out), false, `no lone surrogate with the cut at ${offset}`);
  checked++;
}

// Cell 5 - the stored cap is pinned. If a future edit moves it, this cell fails and the storage and read-weight
// budgets have to be re-argued rather than drifting. 16,000 is the owner's decision of 24 Dec 2026 against 1,557 live
// postings (p50 4,956, p95 8,209, p99 9,661, max 14,469).
assert.strictEqual(DESCRIPTION_STORE_CHARS, 16000, 'the stored cap is 16,000');
assert.ok(DESCRIPTION_EXTRACT_MAX_CHARS > DESCRIPTION_STORE_CHARS, 'extraction still reads more than we store');

console.log(`description extraction test: 5 cells, ${checked + 12} checks passed`);
