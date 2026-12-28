/**
 * scripts/test-job-expiry-candidates-board-seen.ts
 *
 * The one thing that gates INGEST_BOARD_SEEN: a job whose board has a job_board_seen row and whose own stamps have gone
 * stale must NOT come back as an expiry candidate. If it does, turning the flag on deletes live jobs - the board is
 * being read every day, the job is still listed, and the row would be expired on a last_seen_at that stopped moving
 * because that is exactly what the flag does.
 *
 * This runs the DEPLOYED function bodies, not a re-implementation of them: the two `create or replace function`
 * statements are read out of docs/proposed/20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql and applied to an
 * in-process Postgres (PGlite). A cell that re-implemented the predicate in TypeScript would pass while production's
 * function did something else, which is the failure this file exists to prevent.
 *
 * The control matters as much as the assertion: the same fixture is counted with the OLD predicate (expires_at < now OR
 * last_seen_at < unseen cutoff OR posted_at in the max-age band), and it must include the stale job the function
 * excludes. Without that, a fixture whose dates simply never qualified would pass this file and prove nothing.
 *
 * Run: npx tsx scripts/test-job-expiry-candidates-board-seen.ts
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { PGlite } from '@electric-sql/pglite';

const here = path.dirname(new URL(import.meta.url).pathname);
const SQL_FILE = path.resolve(here, '..', 'docs', 'proposed', '20261222_job_board_seen_and_bulk_updates.NOT_APPLIED.sql');

/** Pull one function's create statement out of the SQL file, so the cell follows the file instead of copying it. */
function functionBody(sql: string, name: string): string {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  assert.ok(start >= 0, `the SQL file carries public.${name}`);
  const end = sql.indexOf('\n$$;', start);
  assert.ok(end > start, `public.${name} has a complete body in the SQL file`);
  return sql.slice(start, end + '\n$$;'.length);
}

const DAY = 24 * 60 * 60 * 1000;
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * DAY).toISOString();

async function main() {
  const sql = fs.readFileSync(SQL_FILE, 'utf8');
  const db = new PGlite();

  await db.exec(`
    create table public.jobs (
      id uuid primary key default gen_random_uuid(),
      title text not null,
      company text not null,
      source text,
      source_id text,
      source_type text,
      last_seen_at timestamptz,
      posted_at timestamptz,
      expires_at timestamptz,
      is_active boolean default true,
      status text default 'active'
    );
    create table public.job_board_seen (
      source_id text primary key,
      seen_at timestamptz not null,
      job_count integer not null default 0,
      updated_at timestamptz not null default now()
    );
  `);
  await db.exec(functionBody(sql, 'job_expiry_candidates'));
  await db.exec(functionBody(sql, 'job_expiry_candidate_count'));

  // The fixture. Every job below has the SAME stale dates - 40 days unseen, an expiry three days past, posted 90 days
  // ago - so the only thing that differs between them is the board row, which is the variable under test.
  await db.exec(`
    insert into public.jobs (title, company, source, source_id, source_type, last_seen_at, posted_at, expires_at, is_active)
    values
      ('Live role on a board read yesterday', 'Alpha', 'greenhouse', 'greenhouse:alpha', 'ats',
       now() - interval '40 days', now() - interval '90 days', now() - interval '3 days', true),
      ('Live role on a board with no row', 'Beta', 'lever', 'lever:beta', 'ats',
       now() - interval '40 days', now() - interval '90 days', now() - interval '3 days', true),
      ('Live role on a board last read 8 days ago', 'Gamma', 'workday', 'workday:gamma', 'ats',
       now() - interval '40 days', now() - interval '90 days', now() - interval '3 days', true),
      ('Closed role on a board read yesterday', 'Alpha', 'greenhouse', 'greenhouse:alpha', 'ats',
       now() - interval '40 days', now() - interval '90 days', now() - interval '3 days', false);

    insert into public.job_board_seen (source_id, seen_at, job_count) values
      ('greenhouse:alpha', now() - interval '1 day', 2),
      ('workday:gamma',   now() - interval '8 days', 1);
  `);

  const args = [iso(0), iso(7), iso(45), iso(1825)] as const;
  const candidates = async (skipUnseen: boolean) => {
    const { rows } = await db.query<{ title: string; source_id: string }>(
      `select title, source_id from public.job_expiry_candidates($1, $2, $3, $4, $5, 10000) order by source_id`,
      [...args, skipUnseen]
    );
    return rows;
  };
  const count = async (skipUnseen: boolean) => {
    const { rows } = await db.query<{ c: string }>(
      `select public.job_expiry_candidate_count($1, $2, $3, $4, $5)::text as c`,
      [...args, skipUnseen]
    );
    return Number(rows[0].c);
  };

  // 1. THE ASSERTION THE ROLLOUT RESTS ON.
  const live = await candidates(false);
  const ids = live.map((r) => r.source_id);
  assert.ok(
    !ids.includes('greenhouse:alpha'),
    'a stale job whose board was read yesterday is NOT a candidate (this is the one that would delete live jobs)'
  );
  assert.ok(ids.includes('lever:beta'), 'a stale job on a board with no row IS still a candidate');
  assert.ok(ids.includes('workday:gamma'), 'a stale job whose board was last read 8 days ago IS a candidate');

  // 2. THE CONTROL: the same fixture under the old predicate, which has no board exclusion. If this does not include
  // the alpha job, the fixture never qualified and the assertion above proved nothing.
  const { rows: control } = await db.query<{ n: string }>(`
    select count(*)::text as n from public.jobs j
     where j.is_active = true
       and (j.expires_at < $1
            or j.last_seen_at < $2
            or (j.posted_at < $3 and j.posted_at >= $4))
  `, [...args]);
  assert.strictEqual(Number(control[0].n), 3, 'the old predicate counts all three stale live jobs, including alpha');

  // 3. The count function agrees with the rows, so the dry-run backlog cannot describe a different set.
  assert.strictEqual(await count(false), live.length, 'job_expiry_candidate_count equals the rows the candidates call returns');
  assert.strictEqual(live.length, 2, 'two candidates: beta and gamma');

  // 4. The exclusion covers all three rules, not only the unseen one: with the unseen rule switched off, alpha still
  // qualifies through expires_at, and the board row is what keeps it out.
  const skipUnseen = await candidates(true);
  assert.ok(
    !skipUnseen.some((r) => r.source_id === 'greenhouse:alpha'),
    'with the unseen rule off, a board read inside the window still keeps its jobs out (expires_at would have taken it)'
  );
  assert.ok(skipUnseen.some((r) => r.source_id === 'lever:beta'), 'and a board with no row is still judged on its dates');

  // 5. It is the BOARD ROW doing the work, not the source or the dates: age alpha's row past the window and the job
  // comes back as a candidate.
  await db.exec(`update public.job_board_seen set seen_at = now() - interval '8 days' where source_id = 'greenhouse:alpha'`);
  const afterAging = await candidates(false);
  assert.ok(
    afterAging.some((r) => r.source_id === 'greenhouse:alpha'),
    'once the board row is older than 7 days the job is a candidate again: the exclusion is the board row and nothing else'
  );
  assert.strictEqual(await count(false), 3, 'and the count follows it');

  // 6. A closed job is never a candidate, board row or not.
  const closed = afterAging.filter((r) => r.title.startsWith('Closed role'));
  assert.strictEqual(closed.length, 0, 'an inactive job is not a candidate');

  await db.close();
  console.log('job_expiry_candidates board-seen exclusion: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
