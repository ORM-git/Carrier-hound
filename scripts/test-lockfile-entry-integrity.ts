/**
 * Every entry in package-lock.json that is meant to install something says where it comes from.
 *
 * Why this exists (29 Dec 2026): a lockfile can carry an entry that has a key and no `version` and no `resolved` -
 * a hollow entry. `npm ci` reads such an entry as "there is a package here" and then has nothing to fetch, so the
 * install either fails on a machine that has no warm cache or, worse, resolves something else from the registry and
 * the tree CI builds is not the tree that was reviewed. The lockfile is the only record of what the build installs,
 * and an entry that names neither a version nor a tarball records nothing.
 *
 * The three rules, and why each is not "everything must have a version":
 *
 *   1. The root entry (`packages[""]`) is the project itself. It has a name and dependencies and deliberately no
 *      version or resolved field. Skipping it is not a hole; it is the one entry that is not a dependency.
 *   2. An entry with `link: true` is a workspace symlink. It resolves through `resolved` to a path inside the repo
 *      and npm does not fetch it, so it legitimately carries neither field in some npm versions. It is skipped.
 *   3. Anything else with neither `version` nor `resolved` is a failure: there is nothing to install and nothing to
 *      pin.
 *
 * A fourth case is reported and NOT failed: an entry with `resolved` but no `version`. That pins where the bytes come
 * from without pinning what they are, which is worth seeing - a `git+` or a `file:` dependency can look like this
 * legitimately - but it is not the same defect as a hollow entry and failing on it would make the check argue with
 * dependencies that are correct. It is printed every run so the count is visible rather than discovered later.
 *
 * Run: npx tsx scripts/test-lockfile-entry-integrity.ts
 */
import fs from 'fs';
import path from 'path';

interface LockEntry {
  version?: string;
  resolved?: string;
  link?: boolean;
}

const LOCKFILE = path.resolve(process.cwd(), 'package-lock.json');

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

function readLockfile(): Record<string, LockEntry> {
  const raw = fs.readFileSync(LOCKFILE, 'utf8');
  const parsed = JSON.parse(raw) as { packages?: Record<string, LockEntry>; dependencies?: Record<string, LockEntry> };
  // lockfileVersion 3 and 2 both carry `packages`. Version 1 carries `dependencies`, and its keys are package names
  // rather than install paths; the same three rules apply to them, so it is handled by the same walk.
  const entries = parsed.packages ?? parsed.dependencies ?? {};
  return entries;
}

const entries = readLockfile();
const keys = Object.keys(entries);

check('package-lock.json is readable and has at least one entry', keys.length > 0);

const hollow: string[] = [];
const resolvedWithoutVersion: string[] = [];
let rootSkipped = 0;
let linkSkipped = 0;

for (const key of keys) {
  const entry = entries[key] ?? {};
  if (key === '') { rootSkipped++; continue; }
  if (entry.link === true) { linkSkipped++; continue; }

  const hasVersion = typeof entry.version === 'string' && entry.version.length > 0;
  const hasResolved = typeof entry.resolved === 'string' && entry.resolved.length > 0;

  if (!hasVersion && !hasResolved) hollow.push(key);
  else if (!hasVersion && hasResolved) resolvedWithoutVersion.push(key);
}

// The report comes first so the numbers are in the log even when the check below fails.
console.log(
  `lockfile: ${keys.length} entries, ${rootSkipped} root skipped, ${linkSkipped} link skipped, ` +
  `${resolvedWithoutVersion.length} resolved-without-version, ${hollow.length} hollow`
);

for (const key of resolvedWithoutVersion) {
  console.log(`REPORT resolved without version: ${key} -> ${entries[key].resolved}`);
}

check(
  `no lockfile entry is hollow (neither version nor resolved)${hollow.length ? `: ${hollow.slice(0, 10).join(', ')}` : ''}`,
  hollow.length === 0
);

// A guard on the guard: if the walk ever stopped seeing the tree, both lists would be empty and every check above
// would pass over nothing. The root entry alone is not enough evidence that the file was parsed as a dependency tree.
check('the walk saw dependency entries, not only the root', keys.length - rootSkipped - linkSkipped > 0);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
