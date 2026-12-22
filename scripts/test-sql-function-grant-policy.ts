/**
 * Every function a SQL file creates must revoke the default grant in the same file.
 *
 * Why: PostgREST exposes every function in the public schema that the requesting role can execute, and Postgres grants
 * EXECUTE to PUBLIC by default. A helper written for a worker is therefore a public endpoint the moment it exists: on
 * 22 Dec 2026 two functions shipped that way, one of which let an anonymous caller increment attempts on any job, and
 * they were only caught by looking.
 *
 * The rule is grep-level on purpose. A file that creates a function must also carry, after the create:
 *
 *   revoke execute on function public.<name>(<args>) from public, anon, authenticated;
 *   grant  execute on function public.<name>(<args>) to service_role;
 *
 * and the one reason to skip it is a function the site itself calls from the browser, which needs its grant in the
 * database and a comment saying why.
 *
 * A ratchet, not a wall: 100 functions existed before the rule and are listed in the baseline. Anything new must carry
 * its revoke, or be added to the baseline deliberately, which a reviewer sees in the diff.
 *
 * Run: npx tsx scripts/test-sql-function-grant-policy.ts
 * Regenerate the baseline after a deliberate exemption: add --update
 */
import { readFileSync, writeFileSync, readdirSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(ROOT, 'scripts/sql-function-grant-baseline.json');

const CREATE = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z0-9_]+)\s*\(/gi;

function sqlFiles(): string[] {
  const out: string[] = [];
  for (const dir of ['sql', 'supabase/migrations']) {
    const full = path.join(ROOT, dir);
    let entries: string[] = [];
    try { entries = readdirSync(full); } catch { continue; }
    for (const f of entries.filter((f) => f.endsWith('.sql')).sort()) out.push(path.join(full, f));
  }
  return out;
}

/** Names created in a file with no later revoke of the same name in that file. */
function unrevokedIn(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const found: string[] = [];
  CREATE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CREATE.exec(text))) {
    const name = m[1].toLowerCase();
    const after = text.slice(m.index + m[0].length);
    const revoke = new RegExp(`revoke\\s+execute\\s+on\\s+function\\s+(?:public\\.)?${name}\\b`, 'i');
    if (!revoke.test(after)) found.push(name);
  }
  return found;
}

function scan(): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const file of sqlFiles()) {
    for (const name of unrevokedIn(file)) {
      const rel = path.relative(ROOT, file);
      byName.set(name, [...(byName.get(name) ?? []), rel]);
    }
  }
  return byName;
}

const offenders = scan();
const update = process.argv.includes('--update');

if (update) {
  const baseline = {
    version: 1,
    note: 'Functions that existed before the grant rule. Each was created without a revoke and predates the policy; they are listed rather than fixed in bulk because some are load-bearing for the site. Anything NOT in this list must carry its revoke in the file that creates it.',
    generated: new Date().toISOString().slice(0, 10),
    names: Object.fromEntries([...offenders.keys()].sort().map((n) => [n, offenders.get(n)![0]])),
  };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`sql function grants: baseline written, ${Object.keys(baseline.names).length} pre-existing functions`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as { names: Record<string, string> };
const known = new Set(Object.keys(baseline.names));
const added = [...offenders.keys()].filter((n) => !known.has(n));
const fixed = [...known].filter((n) => !offenders.has(n));

if (fixed.length) {
  console.log(`sql function grants: ${fixed.length} baselined function(s) now carry a revoke (${fixed.slice(0, 5).join(', ')}${fixed.length > 5 ? ', ...' : ''}); shrink the baseline when convenient.`);
}

if (added.length) {
  console.error('sql function grants: FAIL - these functions are created without a revoke in the same file:');
  for (const name of added) console.error(`  ${name}  (${offenders.get(name)!.join(', ')})`);
  console.error('\nAdd, after the create:');
  console.error('  revoke execute on function public.<name>(<args>) from public, anon, authenticated;');
  console.error('  grant  execute on function public.<name>(<args>) to service_role;');
  console.error('or add the name to scripts/sql-function-grant-baseline.json with a reason.');
  process.exit(1);
}

console.log(`sql function grants: ${offenders.size} pre-existing unrevoked (baselined), 0 new. ${fixed.length} fixed since the baseline.`);
