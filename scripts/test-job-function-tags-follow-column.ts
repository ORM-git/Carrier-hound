/**
 * The tag table follows the category column (row 384, migration 20270101n), run on a real Postgres engine (PGlite).
 *
 * The filter sheet counts job_function_tags and the job list filters on the column, so the property tested is the one a
 * reader meets: for every choice, the sheet's count equals the number of jobs the list returns. Both are the repository's
 * own functions (20261230d and 20261226d), loaded from their files.
 *
 * Offline. Run: npx tsx scripts/test-job-function-tags-follow-column.ts
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

import { walkTags } from './backfill-job-function-tags';

const migrations = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'supabase', 'migrations');
const file = (name: string) => fs.readFileSync(path.join(migrations, name), 'utf8');
const SWE = ['Software/Internet/AI', 'Backend Engineering'];
const HR = ['Human Resource/Administrative/Legal', 'Human Resource'];
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

async function database(migrated: boolean, everyFile = false) {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.jobs (id uuid PRIMARY KEY, title text NOT NULL, posted_at timestamptz DEFAULT now(), last_seen_at timestamptz,
      is_active boolean DEFAULT true, status text DEFAULT 'active', job_function_category text, job_function_section text, job_function_source text);
    CREATE TABLE public.job_function_title_map (title_key text PRIMARY KEY, category text, section text, rule text);`);
  await db.exec(file('20261220b_job_function_pill_map.sql'));
  await db.exec(`INSERT INTO public.job_function_pill_map VALUES ('backend engineer','${SWE[0]}','${SWE[1]}','Backend Engineer'),
    ('recruiter','${HR[0]}','${HR[1]}','Recruiter/Sourcer')`);
  await db.exec(file('20261224f_job_function_tags.sql'));
  await db.exec(file('20261226d_job_function_filter_limit_bound.sql').replaceAll('\\`', '`'));
  if (everyFile) {
    await db.exec('ALTER TABLE public.jobs ADD COLUMN verified boolean');
    await db.exec(file('20261227u_job_function_tag_on_write.sql'));
    await db.exec(file('20261229g_job_function_tags_many_per_job.sql'));
  }
  await db.exec(file('20261230d_facet_counts_fast.sql'));
  if (migrated) await db.exec(file('20270101n_job_function_tags_follow_column.sql'));
  return db;
}

const insert = (db: PGlite, n: number, title: string, pair: string[] | null) =>
  db.query('INSERT INTO public.jobs (id, title, job_function_category, job_function_section, job_function_source) VALUES ($1,$2,$3,$4,$5)', [id(n), title, pair?.[0] ?? null, pair?.[1] ?? null, pair ? 'rules:v1' : null]);

/** Every count the sheet shows, against what the list returns for that same choice. Empty means they agree. */
async function disagreements(db: PGlite): Promise<string[]> {
  const counts = (await db.query<any>('SELECT * FROM public.job_function_facet_counts() WHERE category IS NOT NULL')).rows;
  const wrong: string[] = [];
  const check = async (args: [string[] | null, string[] | null, string[] | null], shown: number, label: string) => {
    const listed = Number((await db.query<any>('SELECT count(*) AS n FROM public.jobs_matching_job_function_filter($1,$2,$3,10000)', args)).rows[0].n);
    if (listed !== shown) wrong.push(`${label}: sheet ${shown}, list ${listed}`);
  };
  const sum = (test: (c: any) => boolean) => counts.filter(test).reduce((n, c) => n + Number(c.jobs), 0);
  for (const category of [SWE[0], HR[0]]) await check([[category], null, null], sum((c) => c.category === category), category);
  for (const pill of ['Backend Engineer', 'Recruiter/Sourcer']) await check([null, null, [pill]], sum((c) => c.pill === pill), pill);
  return wrong;
}

const MOVES = `
  UPDATE public.jobs SET job_function_category='${HR[0]}', job_function_section='${HR[1]}', job_function_source='fix' WHERE id='${id(1)}';
  UPDATE public.jobs SET job_function_category=NULL, job_function_section=NULL WHERE id='${id(2)}';
  UPDATE public.jobs SET title='Platform Person' WHERE id='${id(3)}';
  UPDATE public.jobs SET job_function_category='${HR[0]}', job_function_section='${HR[1]}' WHERE id='${id(4)}';`;

async function seed(db: PGlite) {
  for (const n of [1, 2, 3, 5]) await insert(db, n, 'Backend Engineer', SWE);
  await insert(db, 4, 'Recruiter', null);
}

async function run() {
  // Before the migration: the reported fault, reproduced, so the rest of this file is known to be looking at it.
  const old = await database(false);
  await seed(old);
  assert.deepStrictEqual(await disagreements(old), [], 'a fresh insert agrees');
  await old.exec(MOVES);
  assert.ok((await disagreements(old)).length >= 3, 'an update leaves the tag behind without this migration');

  // The same moves with the trigger in place.
  const db = await database(true);
  await seed(db);
  await db.exec(MOVES);
  assert.deepStrictEqual(await disagreements(db), [], 'the sheet and the list agree after every kind of change');
  const tags = (await db.query<any>('SELECT job_id, category, pill, source FROM public.job_function_tags ORDER BY job_id')).rows;
  assert.deepStrictEqual(tags.map((t) => [t.job_id, t.pill]), [[id(1), null], [id(3), null], [id(4), 'Recruiter/Sourcer'], [id(5), 'Backend Engineer']]);
  assert.strictEqual(tags[0].source, 'fix');

  // The traffic that is nearly every update does not touch the tag table.
  const version = async () => (await db.query<any>(`SELECT xmin::text AS v FROM public.job_function_tags WHERE job_id='${id(5)}'`)).rows[0].v;
  const before = await version();
  await db.exec(`UPDATE public.jobs SET last_seen_at=now(); UPDATE public.jobs SET title=title, job_function_category=job_function_category`);
  assert.strictEqual(await version(), before, 'an update that changes none of the three values writes no tag');

  // The repair, on rows that were already wrong: the migration applied to the database above, as production would be.
  await old.exec(`INSERT INTO public.job_function_tags (job_id, rank, category) VALUES ('${id(5)}', 2, 'Consulting')`);
  await old.exec(file('20270101n_job_function_tags_follow_column.sql'));
  const rpc = async (fn: string, args: any) => {
    try {
      return { data: (await old.query(`SELECT * FROM public.${fn}($1,$2)`, [args.p_after, args.p_limit])).rows, error: null };
    } catch (err) {
      return { data: null, error: err as Error };
    }
  };
  const options = { after: null, batch: 2, pauseMs: 0, log: () => {} };
  const counted = await walkTags(rpc, { ...options, apply: false });
  assert.deepStrictEqual([counted.jobsRead, counted.rows, counted.missing, counted.different, counted.leftOver], [5, 4, 1, 2, 1]);
  assert.ok((await disagreements(old)).length > 0, 'counting writes nothing');
  assert.strictEqual((await walkTags(rpc, { ...options, apply: true })).rows, 4);
  assert.deepStrictEqual(await disagreements(old), []);
  assert.strictEqual((await walkTags(rpc, { ...options, apply: true })).rows, 0, 'a second run writes nothing');
  assert.strictEqual((await walkTags(rpc, { ...options, apply: false })).rows, 0);
  assert.strictEqual((await old.query(`SELECT 1 FROM public.job_function_tags WHERE rank = 2`)).rows.length, 1, 'other ranks are left alone');
  await assert.rejects(walkTags(async () => ({ data: null, error: { message: 'timeout' } }), { ...options, after: id(3), apply: true }), /--after=00000000-0000-0000-0000-000000000003/);

  // Applying it twice is harmless.
  await old.exec(file('20270101n_job_function_tags_follow_column.sql'));

  // A database built from every file has 20261229g's writer first. This one takes over, and the counts still match the list.
  const rebuilt = await database(true, true);
  const triggers = (await rebuilt.query<any>(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.jobs'::regclass AND NOT tgisinternal ORDER BY 1`)).rows.map((r) => r.tgname);
  assert.deepStrictEqual(triggers, ['trg_job_function_tag_follows_column', 'trg_job_function_tag_on_insert']);
  await rebuilt.exec(MOVES);
  assert.deepStrictEqual(await disagreements(rebuilt), []);

  // Only the service role may call any of it.
  const open = await db.query(`SELECT p.proname FROM pg_proc p WHERE p.proname LIKE 'job_function_tag%' AND p.proname <> 'job_function_tag_on_insert'
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))`);
  assert.deepStrictEqual(open.rows, []);
  console.log('job function tags follow the column: all passed');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
