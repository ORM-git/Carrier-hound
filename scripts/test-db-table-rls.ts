/**
 * The catalog-side counterpart to scripts/test-sql-table-rls-policy.ts.
 *
 * That one reads files and cannot see a table that was never created by a file. This one reads the schema, so it sees
 * exactly that class - and on 23 Dec 2026 that class was the whole problem: five of the six public tables sitting with
 * RLS off (jobs_backfill_watermark, jobs_country_backfill_snapshot, jobs_country_name_map,
 * salary_backfill_20261210_undo, job_descriptions_free_text_backup_20261223) have no `create table` statement anywhere
 * in the repo. They were created by ad-hoc SQL against the project, so the file check would have passed cleanly on the
 * night a writable public table appeared.
 *
 * Default mode reads supabase/schema.generated.sql, the committed dump. Every public table in it must carry
 * `ALTER TABLE public.<name> ENABLE ROW LEVEL SECURITY` in the same dump, unless it is baselined. The dump is what CI
 * can see, and scripts/check-schema-dump-freshness.ts keeps it in step with production, so a new ad-hoc table reaches
 * this check the next time anyone regenerates the dump - which the freshness check forces.
 *
 * --live runs the same question against a real database when DATABASE_URL is set, and reports what the dump cannot:
 * the estimated row count and the anon privileges on each unprotected table. It needs the `pg` package, which this repo
 * does not depend on; without it the mode prints what to run instead. Nothing here writes.
 *
 * Two limits of the dump mode, both seen on 23 Dec 2026. An enable performed by dynamic SQL is invisible to a text
 * scan: 20261202d_lockdown_backup_and_progress_tables.sql turns RLS on from a DO block over a list of names, so
 * repair_645_backfill_progress reads as unprotected in the dump while production has it on. And a table the dump does
 * not contain cannot be reported at all. Both fail closed, in the direction that costs a false alarm rather than a
 * missed table, which is the direction to fail in.
 *
 * What this cannot do, stated plainly so a green is not read as a guarantee: it cannot stop a table being created. It
 * only reports one that exists, and only when it is run - against the dump after a regeneration, or live against the
 * right database. A table created ad-hoc and never dumped stays invisible until the next dump or the next audit.
 *
 * Run: npx tsx scripts/test-db-table-rls.ts           (dump, offline, what CI runs)
 *      DATABASE_URL=postgres://... npx tsx scripts/test-db-table-rls.ts --live
 * Regenerate the baseline after a deliberate exemption: add --update
 */
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '..');
const DUMP = path.join(ROOT, 'supabase/schema.generated.sql');
const BASELINE = path.join(ROOT, 'scripts/db-table-rls-baseline.json');

const CREATE = /CREATE TABLE (?:IF NOT EXISTS )?public\.([a-z0-9_]+)\s*\(/gi;
const ENABLE = /ALTER TABLE (?:IF EXISTS )?(?:ONLY )?public\.([a-z0-9_]+)\s+ENABLE ROW LEVEL SECURITY/gi;

type Unprotected = { table: string; source: string; detail?: string };

function fromDump(): Unprotected[] {
  const text = readFileSync(DUMP, 'utf8');
  const created = new Set<string>();
  const enabled = new Set<string>();
  CREATE.lastIndex = 0;
  ENABLE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CREATE.exec(text))) created.add(m[1].toLowerCase());
  while ((m = ENABLE.exec(text))) enabled.add(m[1].toLowerCase());
  return [...created]
    .filter((t) => !enabled.has(t))
    .sort()
    .map((t) => ({ table: t, source: 'supabase/schema.generated.sql' }));
}

const LIVE_SQL = `
select c.relname as table_name,
       c.reltuples::bigint as est_rows,
       has_table_privilege('anon', c.oid, 'SELECT') as anon_select,
       has_table_privilege('anon', c.oid, 'INSERT') as anon_insert,
       has_table_privilege('anon', c.oid, 'UPDATE') as anon_update,
       has_table_privilege('anon', c.oid, 'DELETE') as anon_delete
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public'
   and c.relkind = 'r'
   and c.relrowsecurity = false
 order by c.relname`;

/** null means nothing was checked; an empty array means the catalog was read and nothing is unprotected. */
async function fromLive(): Promise<Unprotected[] | null> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.log('db table rls: --live skipped, DATABASE_URL is not set. Nothing checked.');
    return null;
  }
  const pkg = 'pg';
  let pg: { Client: new (c: { connectionString: string }) => any };
  try {
    pg = await import(pkg);
  } catch {
    console.error('db table rls: --live needs the pg package, which this repo does not depend on. Run this instead:');
    console.error(`  psql "$DATABASE_URL" -X -c "${LIVE_SQL.trim().replace(/\s+/g, ' ')}"`);
    return null;
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query(LIVE_SQL);
    return rows.map((r: any) => ({
      table: String(r.table_name),
      source: 'catalog',
      detail:
        `est_rows=${r.est_rows} anon[select=${r.anon_select} insert=${r.anon_insert} ` +
        `update=${r.anon_update} delete=${r.anon_delete}]`,
    }));
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
const args = process.argv.slice(2);
const live = args.includes('--live');
const update = args.includes('--update');

const unprotected = live ? await fromLive() : fromDump();
if (unprotected === null) {
  console.log('db table rls: NOT CHECKED - nothing was read, so nothing is claimed either way.');
  process.exit(0);
}

if (update) {
  const baseline = {
    version: 1,
    note:
      'Public tables with RLS off that are deliberate. Each entry says why it is allowed to stay that way. Anything ' +
      'NOT in this list must have RLS enabled, or the grants removed, before it ships.',
    generated: new Date().toISOString().slice(0, 10),
    source: live ? 'catalog' : 'supabase/schema.generated.sql',
    names: Object.fromEntries(unprotected.map((u) => [u.table, u.detail ?? 'no RLS enable in the dump'])),
  };
  writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + '\n');
  console.log(`db table rls: baseline written from ${baseline.source}, ${unprotected.length} table(s)`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as { names: Record<string, string> };
const known = new Set(Object.keys(baseline.names));
const added = unprotected.filter((u) => !known.has(u.table));
const present = new Set(unprotected.map((u) => u.table));
const fixed = [...known].filter((n) => !present.has(n));

for (const u of unprotected) {
  console.log(`  ${u.table}${u.detail ? `  ${u.detail}` : ''}${known.has(u.table) ? '  (baselined)' : '  NEW'}`);
}

if (fixed.length) {
  console.log(
    `db table rls: ${fixed.length} baselined table(s) are now protected (${fixed.join(', ')}); shrink the baseline.`
  );
}

if (added.length) {
  console.error(`db table rls: FAIL - ${added.length} public table(s) with RLS off and not in the baseline:`);
  for (const u of added) console.error(`  ${u.table}  (${u.source})`);
  console.error('\nEnable RLS on it (alter table public.<name> enable row level security) or revoke the client grants,');
  console.error('and only then add it to scripts/db-table-rls-baseline.json with the reason it is allowed to stay open.');
  process.exit(1);
}

console.log(
  `db table rls: ${unprotected.length} unprotected (${unprotected.length - added.length} baselined), 0 new. ` +
    `${fixed.length} fixed since the baseline. Source: ${live ? 'catalog' : 'schema dump'}.`
);

}

main().catch((err) => {
  console.error('db table rls: FAIL - ' + (err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
