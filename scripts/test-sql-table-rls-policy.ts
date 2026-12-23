/**
 * Every table a migration creates in public must enable row level security in the same file.
 *
 * Why: Supabase's default privileges in this database grant anon and authenticated SELECT, INSERT, UPDATE, DELETE,
 * TRUNCATE, REFERENCES and TRIGGER on every table created in public (pg_default_acl, role postgres, schema public).
 * RLS is the only thing standing between that grant and the data, so a table created without it is readable and
 * writable by anyone holding the public key.
 *
 * On 23 Dec 2026 that happened: job_descriptions_free_text_backup_20261223 was created as a snapshot before a
 * backfill, without RLS, and anon held INSERT, UPDATE and DELETE on its 864 rows for the hours it existed. It looked
 * like bookkeeping, which is why nobody looked at it. The write hole was found by reading the catalog, not by CI.
 *
 * The rule is grep-level on purpose, and file-local:
 *
 *   create table public.<name> (...);
 *   alter table public.<name> enable row level security;
 *
 * in the same file, before or after the create. A later migration that enables RLS for an earlier table does NOT
 * satisfy this check. That is deliberate: the failure mode this guards against is a table that ships open and is
 * closed later, and a check that accepts the later fix cannot see that window at all.
 *
 * This reads files, not the database. A migration applied by hand does not clear it, and a table locked down in
 * production still fails here if the file that created it never enabled RLS. The baseline carries that history.
 *
 * A ratchet, not a wall: tables that predate the rule are listed in scripts/sql-table-rls-baseline.json. Anything new
 * must carry its own RLS enable, or be added to the baseline deliberately, which a reviewer sees in the diff.
 *
 * Run: npx tsx scripts/test-sql-table-rls-policy.ts
 * Regenerate the baseline after a deliberate exemption: add --update
 */
import { readFileSync, writeFileSync, readdirSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(ROOT, 'scripts/sql-table-rls-baseline.json');

// public.<name> followed by a column list or an AS: a table created in another schema is not this guard's business.
const CREATE = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?([a-z0-9_]+)\s*(?:\(|as\b)/gi;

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

/** Table names created in a file with no `enable row level security` for the same name in that file. */
function unprotectedIn(file: string): string[] {
  const text = readFileSync(file, 'utf8');
  const found: string[] = [];
  const seen = new Set<string>();
  CREATE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CREATE.exec(text))) {
    const name = m[1].toLowerCase();
    if (seen.has(name)) continue;
    seen.add(name);
    // The enable may appear before or after the create in the same file; only the file matters.
    const rls = new RegExp(
      `alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?${name}\\s+enable\\s+row\\s+level\\s+security`,
      'i'
    );
    if (!rls.test(text)) found.push(name);
  }
  return found;
}

function scan(): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  for (const file of sqlFiles()) {
    for (const name of unprotectedIn(file)) {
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
    note:
      'Tables that existed before the RLS rule. Each was created in a file that never enables row level security; they ' +
      'are listed rather than fixed in bulk because some are load-bearing and a few are closed by grants instead. ' +
      'Anything NOT in this list must carry `alter table public.<name> enable row level security` in the file that ' +
      'creates it.',
    generated: new Date().toISOString().slice(0, 10),
    names: Object.fromEntries([...offenders.keys()].sort().map((n) => [n, offenders.get(n)![0]])),
  };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`sql table rls: baseline written, ${Object.keys(baseline.names).length} pre-existing tables`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as { names: Record<string, string> };
const known = new Set(Object.keys(baseline.names));
const added = [...offenders.keys()].filter((n) => !known.has(n));
const fixed = [...known].filter((n) => !offenders.has(n));

if (fixed.length) {
  console.log(
    `sql table rls: ${fixed.length} baselined table(s) now enable RLS in their creating file ` +
      `(${fixed.slice(0, 5).join(', ')}${fixed.length > 5 ? ', ...' : ''}); shrink the baseline when convenient.`
  );
}

if (added.length) {
  console.error('sql table rls: FAIL - these tables are created without RLS enabled in the same file:');
  for (const name of added) console.error(`  ${name}  (${offenders.get(name)!.join(', ')})`);
  console.error('\nAdd, in the same file as the create:');
  console.error('  alter table public.<name> enable row level security;');
  console.error('and add policies only if a client role must reach the table.');
  console.error('Or add the name to scripts/sql-table-rls-baseline.json with a reason.');
  process.exit(1);
}

console.log(
  `sql table rls: ${offenders.size} pre-existing unprotected (baselined), 0 new. ${fixed.length} fixed since the baseline.`
);
