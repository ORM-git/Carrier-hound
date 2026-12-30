/**
 * Row 492: an ordinary visit, per board, leaves a row's body-derived columns alone.
 *
 * The guard landed in `3c170074e` as `settleBodyDerivedColumns` in `scripts/ingest.ts`: `scoring_inputs`, `skills` and
 * `top_keywords` are derived again only when the stored body is replaced or the title changed. Row 475's cell proves
 * the rule with an 83-character stub and a title change, which is not the thing that happens on a normal night: seven
 * board types visit their postings again, send the body they sent last time (or a listing snippet of it), and must
 * leave the stored values exactly where they are.
 *
 * So this cell is a table over the seven board types the ingest knows - `greenhouse`, `lever` and `ashby` from the
 * listing payload, `bamboohr`, `oracle`, `paylocity` and `smartrecruiters` through the detail pass (`DETAIL_PASS_TYPES`,
 * scripts/ingest.ts:506) - with each one's ordinary-visit body shape, and it asks the guard the only question that
 * matters: does the patch this visit would write name a derived column?
 *
 * The second half is the state the guard leaves behind: a row already degraded (its values derived from a stub) is NOT
 * repaired by a later ordinary visit that sends the same stub. That is deliberate - repair is a separate job - and it is
 * the half a future "helpful" change to this function would break silently.
 *
 * THE MUTATION THAT SHOULD RED THIS: make `settleBodyDerivedColumns` return `item` instead of `kept` on the unchanged
 * path (scripts/ingest.ts:3037-3043). Every "names no derived column" cell below then fails, because the visit's own
 * values are handed to the write again.
 *
 * Run: npx tsx scripts/test-ingest-body-derived-visits.ts
 */
import { settleBodyDerivedColumns } from './ingest';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const DERIVED = ['scoring_inputs', 'skills', 'top_keywords'] as const;
const names = (patch: Record<string, unknown>) => DERIVED.filter((c) => c in patch);

/** The values a row holds after a real description was read. */
const settled = (from: number) => ({
  scoring_inputs: { v: 2, skills: ['Python', 'SQL', 'AWS'], requiredYearsMin: 5, from },
  skills: ['Python', 'SQL', 'AWS'],
  top_keywords: ['Python', 'SQL', 'AWS'],
});

/** The values a row holds when its only body ever seen was a listing stub. */
const degraded = () => ({
  scoring_inputs: { v: 2, skills: ['Docker'], requiredYearsMin: null, from: 83 },
  skills: ['Docker'],
  top_keywords: ['Docker'],
});

const TITLE = 'Platform Engineer';
const long = (n: number, seed: string) => (seed + ' We build reliable services and care about the people who run them.').repeat(80).slice(0, n - 1) + '.';

/**
 * Each board's ordinary visit. `body` is what that adapter sends for a posting whose stored body is `held`: the same
 * text for a listing board (its payload carries the same description every visit), the same text for a detail-pass
 * board (the detail page is fetched and parsed the same way). The shapes differ in length because the sources do.
 */
const BOARDS: Array<{ type: string; how: string; held: string }> = [
  { type: 'greenhouse', how: 'listing payload, HTML content flattened', held: long(1400, 'We are hiring a platform engineer. ') },
  { type: 'lever', how: 'listing payload, descriptionPlain', held: long(1200, 'Join our platform team. ') },
  { type: 'ashby', how: 'listing payload, descriptionPlain', held: long(1600, 'Platform engineering at scale. ') },
  { type: 'bamboohr', how: 'detail pass, full description', held: long(2200, 'About the role. ') },
  { type: 'oracle', how: 'detail pass, full description', held: long(2600, 'Oracle detail body. ') },
  { type: 'paylocity', how: 'detail pass, full description', held: long(1800, 'Paylocity detail body. ') },
  { type: 'smartrecruiters', how: 'detail pass, full description', held: long(2000, 'SmartRecruiters detail body. ') },
];

// --- Half one: an ordinary visit writes none of the three columns, on every board -------------------------------
for (const board of BOARDS) {
  const stored = { title: TITLE, ...settled(board.held.length) };
  // What the ingest would build for this visit: the same title, the same body, and its own freshly derived values -
  // which is exactly what the guard exists to stop being written.
  const item = { title: TITLE, skills: ['Rust'], top_keywords: ['Rust'], scoring_inputs: { v: 2, skills: ['Rust'], requiredYearsMin: 1, from: board.held.length } };
  const original = { title: TITLE, description: board.held, skills: ['Rust'] } as any;
  const patch = settleBodyDerivedColumns(item, original, stored, board.held);
  check(`${board.type} (${board.how}): an ordinary visit names no derived column`, names(patch).length === 0, { named: names(patch), patch });
  check(`${board.type}: the rest of the row still travels`, patch.title === TITLE, patch);
}

// A visit that sends no body at all - a listing that carried none this time - is the same story.
for (const board of BOARDS) {
  const stored = { title: TITLE, ...settled(1500) };
  const item = { title: TITLE, skills: ['Rust'], top_keywords: ['Rust'], scoring_inputs: { v: 2, skills: ['Rust'], requiredYearsMin: 1, from: 20 } };
  const patch = settleBodyDerivedColumns(item, { title: TITLE, description: '', skills: [] } as any, stored, board.held);
  check(`${board.type}: a visit with no body names no derived column`, names(patch).length === 0, { named: names(patch) });
}

// --- Half two: an already-degraded row is not repaired by a later ordinary visit --------------------------------
const STUB = long(83, 'Join the team that looks after Docker for each of our clients. ');
for (const board of BOARDS) {
  const stored = { title: TITLE, ...degraded() };
  const item = { title: TITLE, skills: ['Docker'], top_keywords: ['Docker'], scoring_inputs: { v: 2, skills: ['Docker'], requiredYearsMin: null, from: 83 } };
  const patch = settleBodyDerivedColumns(item, { title: TITLE, description: STUB, skills: ['Docker'] } as any, stored, STUB);
  check(`${board.type}: a degraded row is not repaired by an ordinary visit that sends the same stub`, names(patch).length === 0, { named: names(patch) });
}

// --- And the one visit that SHOULD rewrite them, so the cells above are not passing because nothing ever writes ---
{
  const stored = { title: TITLE, ...degraded() };
  const rich = long(1400, 'We need Python and SQL experience for our data platform. ');
  const item = { title: TITLE, skills: ['Python', 'SQL'], top_keywords: ['Python', 'SQL'], scoring_inputs: { v: 2, skills: ['Python', 'SQL'], requiredYearsMin: 5, from: rich.length } };
  const patch = settleBodyDerivedColumns(item, { title: TITLE, description: rich, skills: ['Python', 'SQL'] } as any, stored, STUB);
  check('a real body replacing a stub does rewrite all three', names(patch).length === 3, { named: names(patch) });
}
{
  const stored = { title: TITLE, ...settled(1400) };
  const item = { title: 'Staff Platform Engineer', skills: ['Kubernetes'], top_keywords: ['Kubernetes'], scoring_inputs: { v: 2, skills: ['Kubernetes'], requiredYearsMin: 5, from: 1400 } };
  const patch = settleBodyDerivedColumns(item, { title: 'Staff Platform Engineer', description: stored.scoring_inputs ? long(1400, 'x ') : '', skills: [] } as any, stored, long(1400, 'x '));
  // Restated 30 Dec 2026 (rows 492 and 475). This cell used to expect all three columns, and was green because the old
  // guard returned `item` on the unchanged-body path: the three names came from the item literal, never from a
  // derivation. `hasScoringInputsColumn` is set by the schema probe (scripts/ingest.ts:1199) and is false in this
  // harness, so the scoring value cannot be written here at all. The promise this cell can keep is the one that
  // matters: the title change re-derives the two list columns from the row's body, and never writes the visit's values.
  check('a changed title re-derives both list columns', JSON.stringify(names(patch)) === JSON.stringify(['skills', 'top_keywords']), { named: names(patch) });
  check('a changed title writes none of the visit\'s own skills', !((patch.skills ?? []) as string[]).includes('Kubernetes'), { skills: patch.skills });
}

// --- Rows 492 and 475: a title change may not hand the write a weaker value than the row holds -------------------
const RICH = long(1400, 'We need Python and SQL experience for our data platform. ');
{
  // 492: the adapter derived its own values from the text this visit sent. The row's body is the same 1,400 characters,
  // so the title change re-derives from that body - and must never write the visit's own 'Rust' over the row's skills.
  const stored = { title: TITLE, ...settled(RICH.length) };
  const item = { title: 'Staff Platform Engineer', skills: ['Rust'], top_keywords: ['Rust'], scoring_inputs: { v: 2, skills: ['Rust'], requiredYearsMin: 1, from: RICH.length } };
  const patch = settleBodyDerivedColumns(item, { title: 'Staff Platform Engineer', description: RICH, skills: ['Rust'] } as any, stored, RICH);
  const written = (patch.skills ?? []) as string[];
  check('492: a title change writes the row body\'s skills, not the visit\'s', !written.includes('Rust') && written.includes('Python'), { written });
}
{
  // 475: the row's values came from a 1,400-character body; the body in hand is an 83-character stub. A title change
  // on that stub states less than the row holds, so the visit names none of the three and the row keeps what it has.
  const stored = { title: TITLE, ...settled(1400) };
  const item = { title: 'Staff Platform Engineer', skills: ['Docker'], top_keywords: ['Docker'], scoring_inputs: { v: 2, skills: ['Docker'], requiredYearsMin: null, from: STUB.length } };
  const patch = settleBodyDerivedColumns(item, { title: 'Staff Platform Engineer', description: STUB, skills: ['Docker'] } as any, stored, STUB);
  check('475: a title change on a shorter body than the stored value came from names no derived column', names(patch).length === 0, { named: names(patch) });
}
{
  // 492, the empty half: a derivation that finds no skill is not evidence that the posting names none.
  const stored = { title: TITLE, ...settled(1400) };
  const bare = long(1400, 'About us. ');
  const item = { title: 'Staff Platform Engineer', skills: [], top_keywords: [], scoring_inputs: { v: 2, skills: [], requiredYearsMin: null, from: bare.length } };
  const patch = settleBodyDerivedColumns(item, { title: 'Staff Platform Engineer', description: bare, skills: [] } as any, stored, bare);
  check('492: an empty derivation keeps the stored skills', JSON.stringify(patch.skills) === JSON.stringify(stored.skills), { skills: patch.skills, stored: stored.skills });
}

console.log(`\n${passed} passed, ${failed} failed. Local proof only: this exercises the guard, not a live board.`);
if (failed > 0) process.exit(1);
