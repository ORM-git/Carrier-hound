/**
 * Run the older-copy check against a branch: every file the branch touches that main ALSO changed after the branch's
 * base must still carry the identifiers main's copy uses. A branch that fails this was cut from an older file, and the
 * fix is a re-cut against today's main - not a merge, and not a rebase that keeps the old file.
 *
 *   npx tsx scripts/check-stale-copy.ts refs/remotes/origin/some-branch
 *   npx tsx scripts/check-stale-copy.ts HEAD --base origin/main
 *
 * Exit 0 clean, 1 stale, 2 cannot run.
 */
import { execFileSync } from 'node:child_process';
import { isStrayRouteFile, staleSymbols } from './utils/staleCopy';

const args = process.argv.slice(2);
const ref = args.find((a) => !a.startsWith('--')) ?? 'HEAD';
const baseIdx = args.indexOf('--base');
const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : 'origin/main';

function git(...a: string[]): string {
  return execFileSync('git', a, { encoding: 'utf8' });
}
function show(rev: string, path: string): string | null {
  try {
    return execFileSync('git', ['show', `${rev}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

let base: string;
try {
  base = git('merge-base', baseRef, ref).trim();
} catch {
  console.error(`cannot compute merge-base of ${baseRef} and ${ref}`);
  process.exit(2);
}

const changed = git('diff', '--name-only', base, ref).split('\n').filter(Boolean);
const mainChanged = new Set(git('diff', '--name-only', base, baseRef).split('\n').filter(Boolean));
const added = git('diff', '--name-only', '--diff-filter=A', base, ref).split('\n').filter(Boolean);
const allPaths = new Set(git('ls-tree', '-r', '--name-only', ref).split('\n').filter(Boolean));

let checked = 0;
const problems: string[] = [];

for (const path of changed) {
  if (!mainChanged.has(path)) continue; // main did not move this file: it cannot be an older copy
  const mainSrc = show(baseRef, path);
  const branchSrc = show(ref, path);
  if (mainSrc === null) continue;
  if (branchSrc === null) {
    problems.push(`${path}: the file is on ${baseRef} and missing from ${ref}`);
    continue;
  }
  checked += 1;
  for (const { name, count } of staleSymbols(mainSrc, branchSrc)) {
    problems.push(
      `${path}: ${name} (used ${count}x on ${baseRef}, absent here) - a branch cut from an older copy; re-cut the file ` +
        `against today's ${baseRef}, do not merge and do not rebase onto the old file`
    );
  }
}

for (const path of added) {
  if (isStrayRouteFile(path, allPaths)) {
    problems.push(`${path}: added beside an existing page.tsx - a stray copy, not a route; the real change is in the route file`);
  }
}

console.log(`stale-copy check: ${checked} file(s) compared (main moved them after the branch base)`);
if (problems.length === 0) {
  console.log('clean');
  process.exit(0);
}
console.error(`STALE (${problems.length}):`);
for (const p of problems) console.error(`  ${p}`);
process.exit(1);
