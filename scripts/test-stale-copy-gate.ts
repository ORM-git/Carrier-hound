/**
 * Cells for the older-copy check. The two pairs below are the real ones from 22 Dec, cut down: a symbol main uses and
 * the branch does not, once as an exported const and once as a local useCallback, which is the case an export-only
 * check would miss. The shadow-route cell is #3063's stray file.
 */
import assert from 'node:assert/strict';
import { isStrayRouteFile, staleSymbols } from './utils/staleCopy';

let cells = 0;
function ok(name: string, fn: () => void) {
  fn();
  cells += 1;
  console.log(`  ok ${cells} - ${name}`);
}

// Both symbols are used twice on main, because one use is not evidence: a single mention can be a comment, a type, or
// scaffolding, and the gate only speaks when main leans on the name.
const MAIN_PAGE = `
export const clearedDateWindowPatch = () => 1;
export const patched = () => clearedDateWindowPatch() + clearedDateWindowPatch();
const finishDemoTour = useCallback(() => {
  finishDemoTour();
}, []);
`;

ok('flags an exported symbol the branch no longer has', () => {
  const branch = `const finishDemoTour = useCallback(() => {\n  finishDemoTour();\n}, []);\n`;
  const stale = staleSymbols(MAIN_PAGE, branch).map((s) => s.name);
  assert.deepEqual(stale, ['clearedDateWindowPatch']);
});

ok('flags a local callback that was never exported, which is the case that bit', () => {
  const branch = `export const clearedDateWindowPatch = () => 1;\n`;
  const stale = staleSymbols(MAIN_PAGE, branch).map((s) => s.name);
  assert.deepEqual(stale, ['finishDemoTour']);
});

ok('a word that only appears in a comment is not evidence', () => {
  const main = `// the cheaper board goes first\nexport const cheaper = 1;\nconst x = cheaper + cheaper;\n`;
  const branch = `export const cheaper = 1;\nconst x = cheaper + cheaper;\n`;
  assert.deepEqual(staleSymbols(main, branch), []);
});

ok('a symbol main mentions once is not evidence', () => {
  const main = `export const oneOff = 1;\nexport const kept = 2;\nconst y = kept + kept;\n`;
  const branch = `export const kept = 2;\nconst y = kept + kept;\n`;
  assert.deepEqual(staleSymbols(main, branch).map((s) => s.name), []);
});

ok('a branch that still has everything is clean', () => {
  assert.deepEqual(staleSymbols(MAIN_PAGE, MAIN_PAGE), []);
});

ok('flags a stray route file added beside a real page.tsx', () => {
  const paths = new Set(['src/app/start/page.tsx', 'src/app/start/start-page.tsx']);
  assert.equal(isStrayRouteFile('src/app/start/start-page.tsx', paths), true);
});

ok('a real route file added beside a page.tsx is not a stray', () => {
  const paths = new Set(['src/app/start/page.tsx', 'src/app/start/loading.tsx']);
  assert.equal(isStrayRouteFile('src/app/start/loading.tsx', paths), false);
});

ok('an ordinary new page.tsx in a new directory is not a stray', () => {
  const paths = new Set(['src/app/pricing/page.tsx']);
  assert.equal(isStrayRouteFile('src/app/pricing/page.tsx', paths), false);
});

console.log(`stale-copy gate: ${cells} cells passed`);
