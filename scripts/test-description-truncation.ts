/**
 * A description cut at the storage cap (DESCRIPTION_STORE_CHARS) must not end in half an emoji.
 *
 * Measured 22 Dec 2026, and it cost real rows. `cleanAndTruncateDescription` cut at 3,997 with `substring`, which
 * counts UTF-16 code units: when an emoji straddled the cut, the string kept the high surrogate and dropped the low
 * one. `JSON.stringify` then emitted `\ud83d`, Postgres refused the whole request body with "invalid input syntax
 * for type json", and every row in that board's batch was lost - while the source still reported success. Five
 * boards on three sources lost 102 rows in one fire, and the same boards lost rows on 20, 21 and 22 Dec, because
 * the same posting truncates at the same place every time.
 *
 * The cells below run the real function over the real failing shapes and over every cut position, so the boundary
 * cannot move without a cell saying so.
 *
 * Run: npx tsx scripts/test-description-truncation.ts
 */
import assert from 'assert';
import { cleanAndTruncateDescription, DESCRIPTION_STORE_CHARS } from './utils/sanitizer';

/** A lone surrogate anywhere in the string is the thing that breaks the write. */
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function noLone(label: string, text: string | null) {
  assert.ok(text !== null, `${label}: a body this long still truncates to something`);
  assert.strictEqual(LONE.test(text as string), false, `${label}: no lone surrogate in the truncated body`);
  assert.ok((text as string).length <= DESCRIPTION_STORE_CHARS, `${label}: still inside the cap (${(text as string).length})`);
}

// Cell 1 - the exact shape that failed: an emoji sitting across the last three characters of the cap.
// Four characters of padding so the emoji's halves land on CAP-4 and CAP-3, which is where the real boards sat when
// the cap was 4,000. The boundary follows the constant, so raising the cap moves the cells with it instead of leaving
// them testing a length nothing truncates any more.
const CAP = DESCRIPTION_STORE_CHARS;
const straddle = 'a'.repeat(CAP - 4) + '\u{1F3AF}' + 'b'.repeat(500);
noLone('emoji across the cut', cleanAndTruncateDescription(straddle));
assert.ok((cleanAndTruncateDescription(straddle) as string).endsWith('...'), 'the truncated body still says it was cut');

// Cell 2 - every cut position. One body, the emoji walked across the whole boundary window, so no single position
// is left untested. A version that only handles 3,996 passes cell 1 by luck and fails here.
let checked = 0;
for (let offset = CAP - 10; offset <= CAP + 2; offset++) {
  const body = 'a'.repeat(offset) + '\u{1F600}' + 'b'.repeat(200);
  const out = cleanAndTruncateDescription(body);
  noLone(`emoji at ${offset}`, out);
  assert.strictEqual(JSON.parse(JSON.stringify({ description_text: out })).description_text, out, `emoji at ${offset}: survives a JSON round trip`);
  checked++;
}

// Cell 3 - a body that is already broken at the source (half a pair, no partner) must not hand the half on.
const alreadyBroken = 'a'.repeat(CAP - 4) + '\uD83C' + 'b'.repeat(50);
noLone('source carrying half a pair', cleanAndTruncateDescription(alreadyBroken));

// Cell 4 - the ordinary paths still behave: short bodies untouched, null/blank refused, the cap respected.
assert.strictEqual(cleanAndTruncateDescription('short body'), 'short body', 'a short body is returned as it is');
assert.strictEqual(cleanAndTruncateDescription('   '), null, 'whitespace is not a body');
assert.strictEqual(cleanAndTruncateDescription(null), null, 'null is not a body');
// A body under the cap is kept whole and carries no marker: 9,000 characters used to be a cut and is now a posting.
const kept = cleanAndTruncateDescription('x'.repeat(9000)) as string;
assert.strictEqual(kept.length, 9000, 'a 9,000-character body is under the cap and is not cut');
assert.strictEqual(kept.endsWith('...'), false, 'an uncut body carries no marker');
assert.ok((cleanAndTruncateDescription('x'.repeat(DESCRIPTION_STORE_CHARS + 5000)) as string).length <= DESCRIPTION_STORE_CHARS, 'a long body still stops at the cap');

console.log(`description truncation test: 4 cells, ${checked + 9} checks passed`);
