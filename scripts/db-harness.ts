/**
 * Offline test-database harness for test:all's DB suites (the 20 db-read / db-write / db-anon-write-attempt suites in
 * scripts/suite-runner.ts that the guard blocks without a test database).
 *
 * It runs an ephemeral local Supabase stack (Postgres + PostgREST + GoTrue via the Supabase CLI, Docker) from
 * tests/db-harness/supabase/config.toml, then applies, in this fixed order, through psql inside the db container:
 *   supabase/schema.sql -> jobs_public placeholder -> supabase/migrations/*.sql (sorted) -> tests/db-harness/seed/*.sql
 * Seeds are committed SYNTHETIC fixtures. The harness never reads a connection string from the environment: its only
 * target is what `supabase status` reports for this local project, and it refuses anything that is not loopback.
 *
 *   npx tsx scripts/db-harness.ts up      start the stack, apply, write tests/db-harness/.harness.env
 *   npx tsx scripts/db-harness.ts reset   recreate the database and apply again
 *   npx tsx scripts/db-harness.ts dump <file>   pg_dump public schema+data and auth.users, print sha256
 *   npx tsx scripts/db-harness.ts down    stop the stack (no backup) and remove .harness.env
 *
 * test:all picks up .harness.env automatically (scripts/suite-runner.ts); the guard then authorizes DB suites only
 * because CM_DB_HARNESS=local AND the URL is loopback (scripts/lib/test-guard.cjs).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const { isLoopbackUrl } = require('./lib/test-guard.cjs');

const repo = path.resolve(__dirname, '..');
const workdir = path.join(repo, 'tests/db-harness');
const envFile = path.join(workdir, '.harness.env');
const PROJECT_ID = 'cm-db-harness';
const DB_CONTAINER = `supabase_db_${PROJECT_ID}`;

// Migrations that cannot apply on the local stack, with the reason. Any OTHER failure fails the harness.
export const SKIPPED_MIGRATIONS: Record<string, string> = {};

// 20261001_filter_upgrades grants on jobs_public before 20261010 creates it (same local workaround as
// scripts/test-ingest-pglite-integration.ts); 20261010 then replaces it with the real view.
const PLACEHOLDER_SQL = 'CREATE VIEW public.jobs_public AS SELECT id FROM public.jobs;';

/** The ordered list of SQL units the harness applies. Pure: reads committed files only. */
export function applyPlan(root = repo): Array<{ name: string; sql: string }> {
  const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');
  const sorted = (dir: string) => fs.readdirSync(path.join(root, dir)).filter((f) => f.endsWith('.sql')).sort();
  return [
    { name: 'supabase/schema.sql', sql: read('supabase/schema.sql') },
    { name: 'harness: jobs_public placeholder', sql: PLACEHOLDER_SQL },
    ...sorted('supabase/migrations')
      .filter((f) => !SKIPPED_MIGRATIONS[f])
      .map((f) => ({ name: `supabase/migrations/${f}`, sql: read(`supabase/migrations/${f}`) })),
    ...sorted('tests/db-harness/seed').map((f) => ({ name: `tests/db-harness/seed/${f}`, sql: read(`tests/db-harness/seed/${f}`) })),
  ];
}

/** Parses `supabase status -o env` output and refuses any non-loopback API URL. */
export function harnessEnv(statusOutput: string): Record<string, string> {
  const kv: Record<string, string> = {};
  for (const line of statusOutput.split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)="?([^"]*)"?$/);
    if (m) kv[m[1]] = m[2];
  }
  const url = kv.API_URL;
  if (!url || !isLoopbackUrl(url)) throw new Error(`Harness refuses non-loopback API_URL: ${JSON.stringify(url ?? null)}`);
  if (!kv.ANON_KEY || !kv.SERVICE_ROLE_KEY) throw new Error('supabase status gave no ANON_KEY / SERVICE_ROLE_KEY');
  return {
    CM_DB_HARNESS: 'local',
    NEXT_PUBLIC_SUPABASE_URL: url,
    SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: kv.ANON_KEY,
    SUPABASE_ANON_KEY: kv.ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: kv.SERVICE_ROLE_KEY,
    SUPABASE_SERVICE_KEY: kv.SERVICE_ROLE_KEY,
  };
}

function run(cmd: string, args: string[], input?: string) {
  const r = spawnSync(cmd, args, { cwd: repo, input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (r.error) throw r.error;
  return r;
}

function must(cmd: string, args: string[], input?: string) {
  const r = run(cmd, args, input);
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${(r.stderr || r.stdout || '').slice(-2000)}`);
  return r.stdout;
}

const supabase = (...args: string[]) => must('supabase', [...args, '--workdir', workdir]);
const psql = (sql: string, user = 'postgres') =>
  run('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-X'], sql);

function apply() {
  const failed: string[] = [];
  for (const unit of applyPlan()) {
    const r = psql(unit.sql);
    if (r.status !== 0) failed.push(`${unit.name}: ${(r.stderr || '').trim().split('\n').slice(-3).join(' | ')}`);
  }
  if (failed.length) throw new Error(`Harness apply failed (${failed.length}):\n${failed.join('\n')}`);
  psql("NOTIFY pgrst, 'reload schema';");
  console.log(`[harness] applied ${applyPlan().length} SQL units (skipped migrations: ${Object.keys(SKIPPED_MIGRATIONS).length})`);
}

function writeEnv() {
  const env = harnessEnv(supabase('status', '-o', 'env'));
  fs.writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  console.log(`[harness] wrote ${path.relative(repo, envFile)} -> ${env.SUPABASE_URL}`);
}

function dump(out: string) {
  const pgDump = (...a: string[]) => must('docker', ['exec', DB_CONTAINER, 'pg_dump', '-U', 'supabase_admin', '-d', 'postgres', '--no-comments', '--restrict-key=cmdbharness', ...a]);
  // fixed key: pg_dump otherwise writes a random estrict token per dump, the only line that differed between setups
  const text = pgDump('--schema=public') + pgDump('--data-only', '--table=auth.users');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, text);
  console.log(`[harness] dump ${out} sha256=${createHash('sha256').update(text).digest('hex')}`);
}

function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'up') { supabase('start'); apply(); writeEnv(); }
  else if (cmd === 'reset') { supabase('db', 'reset'); apply(); writeEnv(); }
  else if (cmd === 'dump') dump(path.resolve(arg || path.join(workdir, 'out/dump.sql')));
  else if (cmd === 'down') { run('supabase', ['stop', '--no-backup', '--workdir', workdir]); fs.rmSync(envFile, { force: true }); }
  else { console.error('usage: db-harness.ts up | reset | dump <file> | down'); process.exit(2); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) main();
