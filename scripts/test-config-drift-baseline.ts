/**
 * `--update` must not shrink the baseline silently.
 *
 * On 22 Dec a regeneration ran in a sparse checkout and dropped netlify.toml, next.config.mjs and package.json,
 * because writeBaseline() pinned only the files it could see and said nothing about the ones it could not. CI on a
 * real checkout then reported all three as "not in baseline" - drift in a PR that had not touched them. The write
 * is the thing that was wrong: a dropped pin is either a fact about the tree (say so) or a mistake (refuse).
 *
 * Run: npx tsx scripts/test-config-drift-baseline.ts
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { classifyPinRemovals } from './check-config-drift';

const COVERED = ['netlify.toml', 'package.json', '.github/workflows/ci.yml'];
const pin = (files: string[]) => Object.fromEntries(files.map((f) => [f, 'sha-' + f]));

let checks = 0;
const check = (label: string, fn: () => void) => {
  fn();
  checks++;
  console.log(`PASS ${label}`);
};

check('a pin for a file that exists is refused, not dropped', () => {
  const r = classifyPinRemovals(pin(['netlify.toml', 'package.json']), COVERED, pin(['package.json']), (f) => f === 'netlify.toml');
  assert.strictEqual(r.removed.length, 0, 'nothing is silently dropped');
  assert.strictEqual(r.refused.length, 1);
  assert.ok(r.refused[0].startsWith('netlify.toml:'), 'the refusal names the file');
  assert.ok(/exists in this tree/.test(r.refused[0]), 'and says why');
});

check('a pin for a covered file missing from this tree is refused (the sparse-checkout case)', () => {
  const r = classifyPinRemovals(pin(['netlify.toml', 'package.json']), COVERED, pin(['package.json']), () => false);
  assert.strictEqual(r.removed.length, 0);
  assert.strictEqual(r.refused.length, 1);
  assert.ok(/still covered but missing from this tree/.test(r.refused[0]), 'the reason is the partial tree, not the file');
});

check('a pin whose directory is missing is refused, even when the directory is what lists it', () => {
  const r = classifyPinRemovals(
    pin(['.github/workflows/ci.yml']),
    [],
    {},
    () => false,
    (d) => d !== '.github/workflows'
  );
  assert.strictEqual(r.removed.length, 0, 'a missing directory is a partial tree, not a deletion');
  assert.strictEqual(r.refused.length, 1);
  assert.ok(/its directory is not in this tree/.test(r.refused[0]));
});

check('a pin for a file that is gone and no longer covered is reported and dropped', () => {
  const r = classifyPinRemovals(
    pin(['netlify.toml', '.github/workflows/dead-link-dry-run.yml']),
    COVERED,
    pin(['netlify.toml']),
    (f) => f === 'netlify.toml'
  );
  assert.strictEqual(r.refused.length, 0, 'a genuinely removed file does not block the write');
  assert.strictEqual(r.removed.length, 1);
  assert.ok(r.removed[0].startsWith('.github/workflows/dead-link-dry-run.yml:'), 'the drop is named');
  assert.ok(/not in the tree/.test(r.removed[0]), 'and carries its reason');
});

check('a pin that is still present is neither dropped nor refused', () => {
  const r = classifyPinRemovals(pin(COVERED), COVERED, pin(COVERED), () => true);
  assert.deepStrictEqual(r, { removed: [], refused: [] });
});

check('a partial tree refuses every missing covered pin at once, not just the first', () => {
  const r = classifyPinRemovals(pin(COVERED), COVERED, {}, () => false);
  assert.strictEqual(r.removed.length, 0);
  assert.strictEqual(r.refused.length, 3, 'each missing pin is named');
});

// The call site: the CLI must use this predicate and must not write the file when it refuses.
const src = fs.readFileSync(path.resolve(process.cwd(), 'scripts/check-config-drift.ts'), 'utf8');
check('writeBaseline refuses through the tested predicate', () => {
  assert.ok(/classifyPinRemovals\(\s*previous,\s*coveredFiles\(\),\s*hashes/.test(src), 'writeBaseline calls it with the covered set it verifies against');
  const refusal = src.slice(src.indexOf('if (refused.length > 0)'), src.indexOf('if (refused.length > 0)') + 300);
  assert.ok(/process\.exit\(3\)/.test(refusal), 'a refusal exits 3');
  assert.ok(refusal.indexOf('process.exit(3)') < src.indexOf('writeFileSync(BASELINE_PATH'), 'and exits before the baseline is written');
});
check('every dropped pin is printed', () => {
  assert.ok(/for \(const reason of removed\) console\.log\(`Dropped pin: \$\{reason\}`\)/.test(src));
});

console.log(`\nconfig drift baseline test: ${checks} passed`);
