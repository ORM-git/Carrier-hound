// Row 457: the migration that records production's time limits must change nothing there, must restore them on a rebuilt
// database, and must never lower one. docs/statement-timeouts.md has to state the same values.
import assert from 'node:assert';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const migration = fs.readFileSync('supabase/migrations/20270101o_statement_timeouts_as_live.sql', 'utf8');
const doc = fs.readFileSync('docs/statement-timeouts.md', 'utf8');
const recorded = [...migration.matchAll(/^\s*\('(role|function)',\s*'([^']+)',\s*'([^']+)'\)/gm)].map(([, kind, name, limit]) => ({ kind, name, limit }));
const ROLES = ['authenticator', 'anon', 'authenticated', 'service_role'];

async function database(limits: Record<string, string>) {
  const db = new PGlite();
  for (const role of ROLES) await db.exec(`CREATE ROLE ${role}${limits[role] ? `; ALTER ROLE ${role} SET statement_timeout = '${limits[role]}'` : ''}`);
  for (const { kind, name } of recorded) {
    if (kind === 'function') await db.exec(`CREATE FUNCTION ${name} RETURNS integer LANGUAGE sql ${limits[name] ? `SET statement_timeout = '${limits[name]}'` : ''} AS 'SELECT 1'`);
  }
  return db;
}

async function limitsOf(db: PGlite) {
  const { rows } = await db.query<{ name: string; config: string; version: string }>(`
    SELECT r.rolname AS name, array_to_string(s.setconfig, ',') AS config, s.xmin::text AS version FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
    UNION ALL SELECT p.proname, array_to_string(p.proconfig, ','), p.xmin::text FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace ORDER BY 1`);
  return rows;
}

async function run() {
  assert.deepStrictEqual(recorded.filter((r) => r.kind === 'role').map((r) => r.name), ROLES);
  assert.strictEqual(recorded.length, 9);
  const live = Object.fromEntries(recorded.map((r) => [r.name, r.limit]));

  // Production: every value is already there, so not one catalogue row is written.
  const production = await database(live);
  const before = await limitsOf(production);
  await production.exec(migration);
  assert.deepStrictEqual(await limitsOf(production), before, 'nothing is written where the values agree');

  // The same values spelt another way are the same values.
  const spelt = await database({ ...live, service_role: '150000', 'public.radar_location_groups()': '2min' });
  const speltBefore = await limitsOf(spelt);
  await spelt.exec(migration);
  assert.deepStrictEqual(await limitsOf(spelt), speltBefore);

  // A database rebuilt from the older files: shorter or missing limits come up to production's.
  const rebuilt = await database({ authenticator: '15s', anon: '15s', authenticated: '15s', 'public.analyze_after_ingest()': '15s' });
  await rebuilt.exec(migration);
  const after = Object.fromEntries((await limitsOf(rebuilt)).map((r) => [r.name, r.config]));
  for (const { name, limit } of recorded) assert.strictEqual(after[name.replace(/^public\.|\(.*$/g, '')], `statement_timeout=${limit}`, name);

  // A longer live limit, or none on purpose, stops the file, and the lines before it are undone with it.
  for (const limit of ['200s', '0']) {
    const longer = await database({ authenticator: '15s', anon: '15s', authenticated: '15s', service_role: limit });
    const longerBefore = await limitsOf(longer);
    await assert.rejects(longer.exec(migration), /must not lower a limit/);
    assert.deepStrictEqual(await limitsOf(longer), longerBefore);
  }

  // 20261227a drops one of the two count functions: its absence is not an error.
  const dropped = await database(live);
  await dropped.exec('DROP FUNCTION public.jobs_matching_job_function_count(text[], text[], text[])');
  await dropped.exec(migration);

  // The page people read states the same nine values.
  for (const { name, limit } of recorded) {
    const short = name.replace(/^public\.|\(.*$/g, '');
    assert.match(doc, new RegExp(`^\\| \`${short}\` \\| ${limit.replace(/(\d)(s|ms)$/, '$1 $2')} \\|`, 'm'), `docs/statement-timeouts.md: ${short} ${limit}`);
  }
  console.log(`statement timeouts as live: ${recorded.length} values, all passed`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
